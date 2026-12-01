import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import deltaWordmark from "@/assets/delta-wordmark.png";
import { Button } from "@/components/ui/button";
import { Database, Layers, DollarSign, Cloud, Sparkles } from "lucide-react";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Delta — data engineering agent for AWS, GCP, and Azure" },
      {
        name: "description",
        content:
          "Chat with a senior data engineer. Profile datasets, design star / snowflake / medallion / lakehouse architectures across AWS, GCP, and Azure, and get directional cost estimates plus generated SQL, Terraform, and Bicep.",
      },
      { property: "og:title", content: "Delta — data engineering agent" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      {
        property: "og:description",
        content:
          "Profile datasets, design cross-cloud data platforms, and get directional cost estimates plus generated IaC — all in one chat.",
      },
    ],
  }),
  component: Landing,
});

function Landing() {
  const navigate = useNavigate();
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let cancelled = false;
    supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return;
      if (data.session) {
        setSignedIn(true);
        navigate({ to: "/chat", replace: true });
      }
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (session && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) {
        setSignedIn(true);
        navigate({ to: "/chat", replace: true });
      }
    });
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [navigate]);

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border/60">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
          <Link to="/" aria-label="Delta home">
            <img src={deltaWordmark} alt="Delta" className="h-8 w-auto" />
          </Link>
          {signedIn ? (
            <Link to="/chat">
              <Button size="sm">Open Delta</Button>
            </Link>
          ) : (
            <Link to="/auth">
              <Button size="sm">Sign in</Button>
            </Link>
          )}
        </div>
      </header>
      <main>
        <section className="max-w-6xl mx-auto px-6 pt-16 pb-24 text-center">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-card px-3 py-1 text-xs text-muted-foreground mb-6">
            <Sparkles className="size-3 text-primary" />
            Data engineering, on demand
          </div>
          <h1 className="text-4xl md:text-6xl font-semibold tracking-tight max-w-4xl mx-auto">
            A senior data engineer,
            <span className="text-primary"> in your browser.</span>
          </h1>
          <p className="mt-5 text-lg text-muted-foreground max-w-2xl mx-auto">
            Delta profiles your data, asks the questions a good architect would, then designs cross-cloud pipelines with
            directional cost estimates and generated SQL, dbt, Terraform, and Bicep.
          </p>
          <div className="mt-8 flex items-center justify-center gap-3">
            <Link to="/auth">
              <Button size="lg">Start a conversation</Button>
            </Link>
          </div>
        </section>

        <section className="max-w-5xl mx-auto px-6 pb-24 grid md:grid-cols-4 gap-4">
          <FeatureCard icon={<Database className="size-5" />} title="Profile any dataset" body="Upload CSV/JSON. Delta measures nulls, distincts, distributions, and quality issues — without silently distorting your data." />
          <FeatureCard icon={<Layers className="size-5" />} title="Star, snowflake, medallion, lakehouse" body="Named patterns, not vague advice. Delta picks the right one for your access pattern and justifies the tradeoffs." />
          <FeatureCard icon={<Cloud className="size-5" />} title="AWS · GCP · Azure" body="Redshift, BigQuery, Synapse, S3/GCS/ADLS, Glue, Dataflow, Data Factory. Cross-cloud comparisons on demand." />
          <FeatureCard icon={<DollarSign className="size-5" />} title="Directional cost model" body="See storage, query, compute, ETL, and egress cost breakdowns per cloud before you commit to an architecture." />
        </section>
      </main>
      <footer className="border-t border-border/60 py-6 text-center text-xs text-muted-foreground">
        Delta is directional. Verify all cost estimates against your cloud provider before committing spend.
      </footer>
    </div>
  );
}

function FeatureCard({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
  return (
    <div className="rounded-lg border border-border/60 bg-card p-5">
      <div className="text-primary mb-3">{icon}</div>
      <h3 className="font-semibold mb-1">{title}</h3>
      <p className="text-sm text-muted-foreground">{body}</p>
    </div>
  );
}
