import { assertResourceNames, CLOUD_RESOURCE_FIELDS } from "./naming";
import { s3BucketUrl, signedFetch, type AwsCreds } from "./sigv4.server";
import { sanitizeName, type LoadInput, type LoadResult } from "./types";
import { validateName } from "./naming";
import { validateCloudCsv } from "./csv-source";

async function text(res: Response) {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

export async function runAwsLoad(input: LoadInput): Promise<LoadResult> {
  assertResourceNames(input.credentials, CLOUD_RESOURCE_FIELDS);
  assertResourceNames(input.target, CLOUD_RESOURCE_FIELDS);
  validateCloudCsv(input, false);
  const c = input.credentials as Record<string, string>;
  if (!c.accessKeyId || !c.secretAccessKey) throw new Error("AWS connection is missing accessKeyId/secretAccessKey");
  const region = input.target.region || c.region || "us-east-1";
  const creds: AwsCreds = {
    accessKeyId: c.accessKeyId,
    secretAccessKey: c.secretAccessKey,
    sessionToken: c.sessionToken,
    region,
  };

  const bucket = (input.target.bucket || c.bucket || "").trim();
  const bucketName = validateName("s3-bucket", bucket);
  if (!bucketName.ok) throw new Error(`Invalid S3 bucket name: ${bucketName.message}`);
  const prefix = (input.target.prefix || "bronze").replace(/^\/+|\/+$/g, "");
  const database = sanitizeName(input.target.database || "delta_bronze");
  const table = sanitizeName(input.target.table || "dataset");
  const s3Base = s3BucketUrl(bucket, region);

  await input.log("s3:bucket", `Ensuring S3 bucket s3://${bucket} in ${region}`);
  const head = await signedFetch(creds, "s3", { url: `${s3Base}/`, method: "HEAD" });
  if (head.status === 404) {
    const body =
      region === "us-east-1"
        ? undefined
        : `<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>${region}</LocationConstraint></CreateBucketConfiguration>`;
    const created = await signedFetch(creds, "s3", { url: `${s3Base}/`, method: "PUT", body });
    if (!created.ok) throw new Error(`S3 CreateBucket failed (${created.status}): ${await text(created)}`);
    await input.log("s3:bucket", `Created bucket s3://${bucket}`);
  } else if (!head.ok) {
    throw new Error(`S3 bucket ${bucket} is not accessible in ${region} (${head.status}); check permissions and the bucket region.`);
  } else {
    await input.log("s3:bucket", `Bucket already exists`);
  }

  const key = `${prefix}/${table}/${input.file.name}`;
  await input.log("s3:upload", `Uploading ${input.file.name} (${input.file.bytes.byteLength} bytes) to s3://${bucket}/${key}`);
  const put = await signedFetch(creds, "s3", {
    url: `${s3Base}/${key.split("/").map(encodeURIComponent).join("/")}`,
    method: "PUT",
    body: input.file.bytes,
    headers: { "content-type": input.file.contentType },
  });
  if (!put.ok) throw new Error(`S3 PutObject failed (${put.status}): ${await text(put)}`);

  // Glue Data Catalog: database + external table over the S3 prefix (queryable from Athena/Redshift Spectrum).
  const glueUrl = `https://glue.${region}.amazonaws.com/`;
  const glueCall = async (op: string, payload: unknown) =>
    signedFetch(creds, "glue", {
      url: glueUrl,
      method: "POST",
      body: JSON.stringify(payload),
      headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": `AWSGlue.${op}` },
    });

  await input.log("glue:database", `Ensuring Glue database ${database}`);
  const dbRes = await glueCall("CreateDatabase", { DatabaseInput: { Name: database } });
  if (!dbRes.ok) {
    const msg = await text(dbRes);
    if (!msg.includes("AlreadyExistsException")) throw new Error(`Glue CreateDatabase failed: ${msg}`);
  }

  const storageLocation = `s3://${bucket}/${prefix}/${table}/`;
  const tableInput = {
    Name: table,
    TableType: "EXTERNAL_TABLE",
    Parameters: { classification: "csv", "skip.header.line.count": "1", EXTERNAL: "TRUE" },
    StorageDescriptor: {
      Columns: input.columns.map((col) => ({ Name: col.name, Type: "string" })),
      Location: storageLocation,
      InputFormat: "org.apache.hadoop.mapred.TextInputFormat",
      OutputFormat: "org.apache.hadoop.hive.ql.io.HiveIgnoreKeyTextOutputFormat",
      SerdeInfo: {
        SerializationLibrary: "org.apache.hadoop.hive.serde2.OpenCSVSerde",
        Parameters: { separatorChar: ",", quoteChar: '"', escapeChar: "\\" },
      },
    },
  };

  await input.log("glue:table", `Registering table ${database}.${table}`);
  let tblRes = await glueCall("CreateTable", { DatabaseName: database, TableInput: tableInput });
  if (!tblRes.ok) {
    const msg = await text(tblRes);
    if (msg.includes("AlreadyExistsException")) {
      tblRes = await glueCall("UpdateTable", { DatabaseName: database, TableInput: tableInput });
      if (!tblRes.ok) throw new Error(`Glue UpdateTable failed: ${await text(tblRes)}`);
    } else {
      throw new Error(`Glue CreateTable failed: ${msg}`);
    }
  }

  const ddl = `CREATE EXTERNAL TABLE IF NOT EXISTS ${database}.${table} (\n${input.columns
    .map((col) => `  \`${col.name}\` string`)
    .join(",\n")}\n)\nROW FORMAT SERDE 'org.apache.hadoop.hive.serde2.OpenCSVSerde'\nLOCATION '${storageLocation}'\nTBLPROPERTIES ('skip.header.line.count'='1');`;

  await input.log("done", `Loaded into AWS: ${storageLocation} → Glue table ${database}.${table}`);
  return {
    location: storageLocation,
    warehouse: `glue:${database}.${table}`,
    ddl,
    notes: [
      "Query with Athena (set a query result location in Athena settings) or Redshift Spectrum via the Glue catalog.",
      "Raw file is preserved as-is in the bronze prefix — no transformation applied during load.",
    ],
  };
}
