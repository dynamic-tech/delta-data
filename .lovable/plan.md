# Make Delta fluent in Azure identities, IDs and responses

Delta already signs in to Azure, deploys storage, Key Vault and Synapse, and grants roles. Several places mix up identity types or trust a single field (for example, readiness only counts roles assigned directly to the sign-in identity, which misses roles inherited through groups or a higher scope). This plan gives Delta one shared, documented understanding of Azure's identity model and response fields, and makes every Terraform, ARM/YAML and live API path use it.

## 1. One reference for Azure concepts (sourced from Microsoft Learn and GitHub)

A built-in reference — used by the code, the agent's instructions and the readiness page — covering:

- **Tenant (directory)** — `tenantId` / token `tid`; the boundary for identities. The Microsoft corporate tenant stays blocked.
- **Subscription** — `subscriptionId`; billing and resource boundary, belongs to exactly one tenant.
- **App registration (application object)** — the global definition of an app, lives in its home tenant. Identified by `appId` (= client ID, used to sign in) and its own object `id`. Secrets and certificates live here.
- **Service principal (Enterprise application)** — the per-tenant instance of an app; "Enterprise applications" in the portal lists these. Has its own object `id`, which is what role assignments use as `principalId`. Same `appId` as its registration.
- **Managed identity** — a service principal Azure creates for a resource (system-assigned: `identity.principalId` + `identity.tenantId`) or as its own resource (user-assigned: `principalId`, `clientId`, resource ID).
- **Users and groups** — `principalType` User / Group; roles reached through a group count.
- **Role definition vs role assignment** — definition GUID is fixed per built-in role (Contributor, Owner, User Access Administrator, Storage Blob Data Contributor, Key Vault Secrets User...); an assignment has its own GUID `name`, a `scope`, a `principalId` and `principalType`.
- **Resource IDs** — how to read `/subscriptions/{guid}/resourceGroups/{name}/providers/{namespace}/{type}/{name}` and scope inheritance (management group > subscription > resource group > resource).

A field glossary explains every GUID Delta meets: `appId`/`clientId`, `id`/`objectId`/`oid`, `principalId`, `principalName`/`signInName` (display only, never for matching), `tenantId`/`tid`, `roleDefinitionId`, assignment `name`, `correlationId`, `provisioningState`.

## 2. Correct identity handling everywhere

- At sign-in Delta resolves and stores, for the connection: tenant, client ID, the service principal's object ID (from token `oid`, cross-checked with Graph when allowed), and display name — shown on the connection and readiness pages with plain labels.
- Role checks match by object ID only, include assignments inherited from higher scopes and from group membership, and use role definition GUIDs, never role names.
- Generated `az` fix commands use `--assignee-object-id` plus `--assignee-principal-type`, avoiding the Graph lookup that fails for restricted identities.
- Role assignments in ARM and Terraform get deterministic GUID names (`guid(scope, principal, role)`), always set `principalType`, and wait for managed identities to exist, avoiding "PrincipalNotFound" replication errors (with bounded retry).
- An existing identical assignment ("RoleAssignmentExists") is treated as success.

## 3. Response handling that matches Azure's behaviour

- Long-running operations: follow `Azure-AsyncOperation` / `Location` headers and `Retry-After`, read `provisioningState` (Succeeded / Failed / Canceled / still running).
- Errors parsed from nested `error.code`, `error.message`, `error.details[]` and deployment operation lists, mapped to plain fixes (AuthorizationFailed, MissingSubscriptionRegistration, StorageAccountAlreadyTaken, InvalidTemplate, quota errors).
- Pagination via `nextLink`; throttling (429) honoured.
- Record `x-ms-correlation-request-id` with each step for support.

## 4. Terraform and YAML parity

- Terraform output uses `azurerm` correctly: `azurerm_role_assignment` with `principal_id` from `identity[0].principal_id`, `skip_service_principal_aad_check` for fresh identities, `azurerm_client_config` for tenant/object IDs, provider registration notes.
- YAML/ARM output uses the same resource IDs, API versions and assignment names as the live deployer, so all three paths describe identical resources.
- Validation (before deploy and after failure) checks these identity rules too.

## 5. Agent knowledge

The agent's instructions gain a concise version of the reference so explanations in chat are accurate (e.g. "the client ID identifies the app; roles are granted to the service principal's object ID"), and it never treats a display name as an identifier.

## Technical notes

- New `src/lib/cloud/azure-model.ts` (pure, tested): built-in role GUID table, resource ID parser/builder, field glossary, `principalType` enum, error-code → fix mapping.
- New `src/lib/cloud/azure-http.server.ts`: shared ARM fetch with LRO polling, `Retry-After`, `nextLink`, structured error parsing, correlation id capture; used by `azure-target`, `apply`, `verify`, `synapse`, `readiness`.
- `readiness.server.ts`: list assignments with `$filter=atScope()` at subscription and RG, `assignedTo('{oid}')` to include group-derived roles; GUID-based role matching.
- `templates.ts` / `package.ts`: deterministic `guid()` names, `principalType`, `dependsOn` identity, Terraform `skip_service_principal_aad_check`; snapshots updated.
- `credential-spec.ts` + connections UI: store and show resolved `servicePrincipalObjectId`.
- `system-prompt.ts`: identity reference summary.
- Tests: resource ID parsing, role matching (direct, inherited, group), error mapping, LRO polling, template snapshots.
- Sources reviewed during build: Microsoft Learn (Entra app and service principal objects, managed identities, Azure RBAC, ARM async operations, error codes), azurerm provider docs and Azure REST API specs on GitHub.
