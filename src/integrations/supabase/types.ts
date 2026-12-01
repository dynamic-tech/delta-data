export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      agent_errors: {
        Row: {
          created_at: string
          detail: Json
          id: string
          message: string
          source: string
          thread_id: string | null
          user_id: string | null
          workspace_id: string | null
        }
        Insert: {
          created_at?: string
          detail?: Json
          id?: string
          message: string
          source?: string
          thread_id?: string | null
          user_id?: string | null
          workspace_id?: string | null
        }
        Update: {
          created_at?: string
          detail?: Json
          id?: string
          message?: string
          source?: string
          thread_id?: string | null
          user_id?: string | null
          workspace_id?: string | null
        }
        Relationships: []
      }
      architecture_plans: {
        Row: {
          cloud: string
          cost_estimate: Json | null
          created_at: string
          dataset_id: string | null
          diagram_md: string | null
          id: string
          pattern: string
          rationale: string | null
          requirements: Json | null
          thread_id: string | null
          tier: string
          title: string
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          cloud: string
          cost_estimate?: Json | null
          created_at?: string
          dataset_id?: string | null
          diagram_md?: string | null
          id?: string
          pattern: string
          rationale?: string | null
          requirements?: Json | null
          thread_id?: string | null
          tier: string
          title: string
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          cloud?: string
          cost_estimate?: Json | null
          created_at?: string
          dataset_id?: string | null
          diagram_md?: string | null
          id?: string
          pattern?: string
          rationale?: string | null
          requirements?: Json | null
          thread_id?: string | null
          tier?: string
          title?: string
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "architecture_plans_dataset_id_fkey"
            columns: ["dataset_id"]
            isOneToOne: false
            referencedRelation: "datasets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "architecture_plans_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "architecture_plans_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_log: {
        Row: {
          action: string
          created_at: string
          detail: Json
          entity: string
          entity_id: string | null
          id: string
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          action: string
          created_at?: string
          detail?: Json
          entity: string
          entity_id?: string | null
          id?: string
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          action?: string
          created_at?: string
          detail?: Json
          entity?: string
          entity_id?: string | null
          id?: string
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "audit_log_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      catalog_objects: {
        Row: {
          columns: Json
          connection_id: string | null
          created_at: string
          database_name: string
          dataset_id: string | null
          description: string | null
          external_workspace: string | null
          id: string
          last_loaded_at: string | null
          layer: string
          location: string | null
          object_type: string
          provider: string
          row_count: number | null
          run_id: string | null
          size_bytes: number | null
          source: string | null
          table_name: string
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          columns?: Json
          connection_id?: string | null
          created_at?: string
          database_name: string
          dataset_id?: string | null
          description?: string | null
          external_workspace?: string | null
          id?: string
          last_loaded_at?: string | null
          layer?: string
          location?: string | null
          object_type?: string
          provider: string
          row_count?: number | null
          run_id?: string | null
          size_bytes?: number | null
          source?: string | null
          table_name: string
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          columns?: Json
          connection_id?: string | null
          created_at?: string
          database_name?: string
          dataset_id?: string | null
          description?: string | null
          external_workspace?: string | null
          id?: string
          last_loaded_at?: string | null
          layer?: string
          location?: string | null
          object_type?: string
          provider?: string
          row_count?: number | null
          run_id?: string | null
          size_bytes?: number | null
          source?: string | null
          table_name?: string
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "catalog_objects_connection_id_fkey"
            columns: ["connection_id"]
            isOneToOne: false
            referencedRelation: "cloud_connections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "catalog_objects_dataset_id_fkey"
            columns: ["dataset_id"]
            isOneToOne: false
            referencedRelation: "datasets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "catalog_objects_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "load_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "catalog_objects_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      cloud_connections: {
        Row: {
          created_at: string
          credential_hint: string | null
          id: string
          label: string
          provider: string
          region: string | null
          scope: string
          status: string
          subscription_id: string | null
          tenant_id: string | null
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          created_at?: string
          credential_hint?: string | null
          id?: string
          label: string
          provider: string
          region?: string | null
          scope?: string
          status?: string
          subscription_id?: string | null
          tenant_id?: string | null
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          created_at?: string
          credential_hint?: string | null
          id?: string
          label?: string
          provider?: string
          region?: string | null
          scope?: string
          status?: string
          subscription_id?: string | null
          tenant_id?: string | null
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cloud_connections_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      cloud_credentials: {
        Row: {
          connection_id: string
          created_at: string
          id: string
          payload: Json
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          connection_id: string
          created_at?: string
          id?: string
          payload: Json
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          connection_id?: string
          created_at?: string
          id?: string
          payload?: Json
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cloud_credentials_connection_id_fkey"
            columns: ["connection_id"]
            isOneToOne: true
            referencedRelation: "cloud_connections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cloud_credentials_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      cloud_deployment_events: {
        Row: {
          created_at: string
          deployment_id: string
          detail: Json | null
          id: string
          level: string
          message: string
          step: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          deployment_id: string
          detail?: Json | null
          id?: string
          level?: string
          message: string
          step: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          deployment_id?: string
          detail?: Json | null
          id?: string
          level?: string
          message?: string
          step?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cloud_deployment_events_deployment_id_fkey"
            columns: ["deployment_id"]
            isOneToOne: false
            referencedRelation: "cloud_deployments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cloud_deployment_events_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      cloud_deployments: {
        Row: {
          connection_id: string | null
          error: string | null
          external_ref: string | null
          files: Json
          finished_at: string | null
          id: string
          last_checked_at: string | null
          load_run_id: string | null
          mode: string
          needs_fix: boolean
          pipeline_id: string | null
          plan_id: string | null
          project_name: string | null
          provider: string
          resources: Json
          started_at: string
          status: string
          user_id: string
          validation: Json | null
          verified_at: string | null
          verify_deadline_at: string | null
          workspace_id: string
        }
        Insert: {
          connection_id?: string | null
          error?: string | null
          external_ref?: string | null
          files?: Json
          finished_at?: string | null
          id?: string
          last_checked_at?: string | null
          load_run_id?: string | null
          mode?: string
          needs_fix?: boolean
          pipeline_id?: string | null
          plan_id?: string | null
          project_name?: string | null
          provider: string
          resources?: Json
          started_at?: string
          status?: string
          user_id: string
          validation?: Json | null
          verified_at?: string | null
          verify_deadline_at?: string | null
          workspace_id: string
        }
        Update: {
          connection_id?: string | null
          error?: string | null
          external_ref?: string | null
          files?: Json
          finished_at?: string | null
          id?: string
          last_checked_at?: string | null
          load_run_id?: string | null
          mode?: string
          needs_fix?: boolean
          pipeline_id?: string | null
          plan_id?: string | null
          project_name?: string | null
          provider?: string
          resources?: Json
          started_at?: string
          status?: string
          user_id?: string
          validation?: Json | null
          verified_at?: string | null
          verify_deadline_at?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cloud_deployments_connection_id_fkey"
            columns: ["connection_id"]
            isOneToOne: false
            referencedRelation: "cloud_connections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cloud_deployments_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      cost_records: {
        Row: {
          amount_usd: number
          category: string
          id: string
          load_run_id: string | null
          note: string | null
          object_id: string | null
          occurred_at: string
          pipeline_run_id: string | null
          provider: string
          units: Json
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          amount_usd?: number
          category: string
          id?: string
          load_run_id?: string | null
          note?: string | null
          object_id?: string | null
          occurred_at?: string
          pipeline_run_id?: string | null
          provider: string
          units?: Json
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          amount_usd?: number
          category?: string
          id?: string
          load_run_id?: string | null
          note?: string | null
          object_id?: string | null
          occurred_at?: string
          pipeline_run_id?: string | null
          provider?: string
          units?: Json
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cost_records_load_run_id_fkey"
            columns: ["load_run_id"]
            isOneToOne: false
            referencedRelation: "load_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cost_records_object_id_fkey"
            columns: ["object_id"]
            isOneToOne: false
            referencedRelation: "catalog_objects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cost_records_pipeline_run_id_fkey"
            columns: ["pipeline_run_id"]
            isOneToOne: false
            referencedRelation: "pipeline_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cost_records_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      dataset_profiles: {
        Row: {
          cleaning_proposals: Json
          column_stats: Json
          created_at: string
          dataset_id: string
          id: string
          quality_issues: Json
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          cleaning_proposals?: Json
          column_stats: Json
          created_at?: string
          dataset_id: string
          id?: string
          quality_issues?: Json
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          cleaning_proposals?: Json
          column_stats?: Json
          created_at?: string
          dataset_id?: string
          id?: string
          quality_issues?: Json
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "dataset_profiles_dataset_id_fkey"
            columns: ["dataset_id"]
            isOneToOne: false
            referencedRelation: "datasets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dataset_profiles_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      datasets: {
        Row: {
          column_count: number | null
          created_at: string
          description: string | null
          id: string
          name: string
          row_count: number | null
          sample_rows: Json | null
          size_bytes: number | null
          source_type: string
          storage_path: string | null
          thread_id: string | null
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          column_count?: number | null
          created_at?: string
          description?: string | null
          id?: string
          name: string
          row_count?: number | null
          sample_rows?: Json | null
          size_bytes?: number | null
          source_type: string
          storage_path?: string | null
          thread_id?: string | null
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          column_count?: number | null
          created_at?: string
          description?: string | null
          id?: string
          name?: string
          row_count?: number | null
          sample_rows?: Json | null
          size_bytes?: number | null
          source_type?: string
          storage_path?: string | null
          thread_id?: string | null
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "datasets_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "datasets_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      generated_artifacts: {
        Row: {
          content: string
          created_at: string
          filename: string
          id: string
          kind: string
          plan_id: string
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          content: string
          created_at?: string
          filename: string
          id?: string
          kind: string
          plan_id: string
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          content?: string
          created_at?: string
          filename?: string
          id?: string
          kind?: string
          plan_id?: string
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "generated_artifacts_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "architecture_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "generated_artifacts_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      github_accounts: {
        Row: {
          avatar_url: string | null
          created_at: string
          github_user_id: number
          id: string
          login: string
          payload: Json
          scopes: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          github_user_id: number
          id?: string
          login: string
          payload: Json
          scopes?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          github_user_id?: number
          id?: string
          login?: string
          payload?: Json
          scopes?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      github_connections: {
        Row: {
          account_id: string | null
          account_login: string | null
          auth_type: string
          base_path: string
          created_at: string
          default_branch: string
          id: string
          label: string
          last_synced_at: string | null
          repo_name: string
          repo_owner: string
          scope: string
          status: string
          updated_at: string
          user_id: string
          workspace_id: string
        }
        Insert: {
          account_id?: string | null
          account_login?: string | null
          auth_type?: string
          base_path?: string
          created_at?: string
          default_branch?: string
          id?: string
          label: string
          last_synced_at?: string | null
          repo_name: string
          repo_owner: string
          scope?: string
          status?: string
          updated_at?: string
          user_id: string
          workspace_id: string
        }
        Update: {
          account_id?: string | null
          account_login?: string | null
          auth_type?: string
          base_path?: string
          created_at?: string
          default_branch?: string
          id?: string
          label?: string
          last_synced_at?: string | null
          repo_name?: string
          repo_owner?: string
          scope?: string
          status?: string
          updated_at?: string
          user_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "github_connections_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "github_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "github_connections_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      github_credentials: {
        Row: {
          connection_id: string
          created_at: string
          payload: Json
          updated_at: string
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          connection_id: string
          created_at?: string
          payload: Json
          updated_at?: string
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          connection_id?: string
          created_at?: string
          payload?: Json
          updated_at?: string
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "github_credentials_connection_id_fkey"
            columns: ["connection_id"]
            isOneToOne: true
            referencedRelation: "github_connections"
            referencedColumns: ["id"]
          },
        ]
      }
      lineage_edges: {
        Row: {
          created_at: string
          id: string
          pipeline_id: string | null
          source_label: string | null
          source_object_id: string | null
          target_object_id: string
          transform: string | null
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          pipeline_id?: string | null
          source_label?: string | null
          source_object_id?: string | null
          target_object_id: string
          transform?: string | null
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          pipeline_id?: string | null
          source_label?: string | null
          source_object_id?: string | null
          target_object_id?: string
          transform?: string | null
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "lineage_edges_source_object_id_fkey"
            columns: ["source_object_id"]
            isOneToOne: false
            referencedRelation: "catalog_objects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lineage_edges_target_object_id_fkey"
            columns: ["target_object_id"]
            isOneToOne: false
            referencedRelation: "catalog_objects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lineage_edges_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      load_run_events: {
        Row: {
          created_at: string
          detail: Json | null
          id: string
          level: string
          message: string
          run_id: string
          step: string
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          created_at?: string
          detail?: Json | null
          id?: string
          level?: string
          message: string
          run_id: string
          step: string
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          created_at?: string
          detail?: Json | null
          id?: string
          level?: string
          message?: string
          run_id?: string
          step?: string
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "load_run_events_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "load_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "load_run_events_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      load_runs: {
        Row: {
          connection_id: string | null
          dataset_id: string | null
          error: string | null
          finished_at: string | null
          id: string
          plan_id: string | null
          provider: string
          started_at: string
          status: string
          target: Json | null
          thread_id: string | null
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          connection_id?: string | null
          dataset_id?: string | null
          error?: string | null
          finished_at?: string | null
          id?: string
          plan_id?: string | null
          provider: string
          started_at?: string
          status?: string
          target?: Json | null
          thread_id?: string | null
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          connection_id?: string | null
          dataset_id?: string | null
          error?: string | null
          finished_at?: string | null
          id?: string
          plan_id?: string | null
          provider?: string
          started_at?: string
          status?: string
          target?: Json | null
          thread_id?: string | null
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "load_runs_connection_id_fkey"
            columns: ["connection_id"]
            isOneToOne: false
            referencedRelation: "cloud_connections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "load_runs_dataset_id_fkey"
            columns: ["dataset_id"]
            isOneToOne: false
            referencedRelation: "datasets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "load_runs_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "architecture_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "load_runs_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "load_runs_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      messages: {
        Row: {
          ai_message_id: string | null
          created_at: string
          id: string
          parts: Json
          role: string
          seq: number
          thread_id: string
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          ai_message_id?: string | null
          created_at?: string
          id?: string
          parts: Json
          role: string
          seq?: never
          thread_id: string
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          ai_message_id?: string | null
          created_at?: string
          id?: string
          parts?: Json
          role?: string
          seq?: never
          thread_id?: string
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "messages_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "messages_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      pipeline_runs: {
        Row: {
          error: string | null
          finished_at: string | null
          id: string
          pipeline_id: string
          started_at: string
          stats: Json
          status: string
          steps: Json
          trigger: string
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          error?: string | null
          finished_at?: string | null
          id?: string
          pipeline_id: string
          started_at?: string
          stats?: Json
          status?: string
          steps?: Json
          trigger?: string
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          error?: string | null
          finished_at?: string | null
          id?: string
          pipeline_id?: string
          started_at?: string
          stats?: Json
          status?: string
          steps?: Json
          trigger?: string
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pipeline_runs_pipeline_id_fkey"
            columns: ["pipeline_id"]
            isOneToOne: false
            referencedRelation: "pipelines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pipeline_runs_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      pipelines: {
        Row: {
          config: Json
          connection_id: string | null
          created_at: string
          dataset_id: string | null
          description: string | null
          enabled: boolean
          id: string
          incremental_mode: string
          last_run_at: string | null
          merge_keys: string[]
          name: string
          next_run_at: string | null
          plan_id: string | null
          provider: string
          schedule_cron: string | null
          steps: Json
          thread_id: string | null
          updated_at: string
          user_id: string
          watermark_column: string | null
          watermark_value: string | null
          workspace_id: string | null
        }
        Insert: {
          config?: Json
          connection_id?: string | null
          created_at?: string
          dataset_id?: string | null
          description?: string | null
          enabled?: boolean
          id?: string
          incremental_mode?: string
          last_run_at?: string | null
          merge_keys?: string[]
          name: string
          next_run_at?: string | null
          plan_id?: string | null
          provider: string
          schedule_cron?: string | null
          steps?: Json
          thread_id?: string | null
          updated_at?: string
          user_id: string
          watermark_column?: string | null
          watermark_value?: string | null
          workspace_id?: string | null
        }
        Update: {
          config?: Json
          connection_id?: string | null
          created_at?: string
          dataset_id?: string | null
          description?: string | null
          enabled?: boolean
          id?: string
          incremental_mode?: string
          last_run_at?: string | null
          merge_keys?: string[]
          name?: string
          next_run_at?: string | null
          plan_id?: string | null
          provider?: string
          schedule_cron?: string | null
          steps?: Json
          thread_id?: string | null
          updated_at?: string
          user_id?: string
          watermark_column?: string | null
          watermark_value?: string | null
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pipelines_connection_id_fkey"
            columns: ["connection_id"]
            isOneToOne: false
            referencedRelation: "cloud_connections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pipelines_dataset_id_fkey"
            columns: ["dataset_id"]
            isOneToOne: false
            referencedRelation: "datasets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pipelines_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "architecture_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pipelines_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pipelines_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          created_at: string
          display_name: string | null
          id: string
        }
        Insert: {
          created_at?: string
          display_name?: string | null
          id: string
        }
        Update: {
          created_at?: string
          display_name?: string | null
          id?: string
        }
        Relationships: []
      }
      quality_checks: {
        Row: {
          column_name: string | null
          config: Json
          created_at: string
          enabled: boolean
          id: string
          kind: string
          name: string
          object_id: string | null
          pipeline_id: string | null
          severity: string
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          column_name?: string | null
          config?: Json
          created_at?: string
          enabled?: boolean
          id?: string
          kind: string
          name: string
          object_id?: string | null
          pipeline_id?: string | null
          severity?: string
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          column_name?: string | null
          config?: Json
          created_at?: string
          enabled?: boolean
          id?: string
          kind?: string
          name?: string
          object_id?: string | null
          pipeline_id?: string | null
          severity?: string
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "quality_checks_object_id_fkey"
            columns: ["object_id"]
            isOneToOne: false
            referencedRelation: "catalog_objects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quality_checks_pipeline_id_fkey"
            columns: ["pipeline_id"]
            isOneToOne: false
            referencedRelation: "pipelines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quality_checks_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      quality_results: {
        Row: {
          check_id: string
          created_at: string
          id: string
          message: string | null
          observed: Json
          passed: boolean
          pipeline_run_id: string | null
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          check_id: string
          created_at?: string
          id?: string
          message?: string | null
          observed?: Json
          passed: boolean
          pipeline_run_id?: string | null
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          check_id?: string
          created_at?: string
          id?: string
          message?: string | null
          observed?: Json
          passed?: boolean
          pipeline_run_id?: string | null
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "quality_results_check_id_fkey"
            columns: ["check_id"]
            isOneToOne: false
            referencedRelation: "quality_checks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quality_results_pipeline_run_id_fkey"
            columns: ["pipeline_run_id"]
            isOneToOne: false
            referencedRelation: "pipeline_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quality_results_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      threads: {
        Row: {
          context_summary: string | null
          created_at: string
          github_connection_id: string | null
          id: string
          summary_covered_count: number
          title: string
          updated_at: string
          user_id: string
          workspace_id: string | null
        }
        Insert: {
          context_summary?: string | null
          created_at?: string
          github_connection_id?: string | null
          id?: string
          summary_covered_count?: number
          title?: string
          updated_at?: string
          user_id: string
          workspace_id?: string | null
        }
        Update: {
          context_summary?: string | null
          created_at?: string
          github_connection_id?: string | null
          id?: string
          summary_covered_count?: number
          title?: string
          updated_at?: string
          user_id?: string
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "threads_github_connection_id_fkey"
            columns: ["github_connection_id"]
            isOneToOne: false
            referencedRelation: "github_connections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "threads_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      workspace_governance_rules: {
        Row: {
          block_on_fail: boolean
          cost_tolerance_pct: number
          created_at: string
          id: string
          max_duplicate_pct: number
          max_monthly_cost_usd: number
          max_null_pct: number
          min_row_count: number
          notes: string | null
          require_preflight: boolean
          updated_at: string
          updated_by: string | null
          workspace_id: string
        }
        Insert: {
          block_on_fail?: boolean
          cost_tolerance_pct?: number
          created_at?: string
          id?: string
          max_duplicate_pct?: number
          max_monthly_cost_usd?: number
          max_null_pct?: number
          min_row_count?: number
          notes?: string | null
          require_preflight?: boolean
          updated_at?: string
          updated_by?: string | null
          workspace_id: string
        }
        Update: {
          block_on_fail?: boolean
          cost_tolerance_pct?: number
          created_at?: string
          id?: string
          max_duplicate_pct?: number
          max_monthly_cost_usd?: number
          max_null_pct?: number
          min_row_count?: number
          notes?: string | null
          require_preflight?: boolean
          updated_at?: string
          updated_by?: string | null
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_governance_rules_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: true
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspace_invites: {
        Row: {
          accepted_at: string | null
          accepted_by: string | null
          created_at: string
          email: string
          expires_at: string
          id: string
          invited_by: string
          role: Database["public"]["Enums"]["workspace_role"]
          token: string
          workspace_id: string
        }
        Insert: {
          accepted_at?: string | null
          accepted_by?: string | null
          created_at?: string
          email: string
          expires_at?: string
          id?: string
          invited_by: string
          role?: Database["public"]["Enums"]["workspace_role"]
          token?: string
          workspace_id: string
        }
        Update: {
          accepted_at?: string | null
          accepted_by?: string | null
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          invited_by?: string
          role?: Database["public"]["Enums"]["workspace_role"]
          token?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_invites_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspace_members: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["workspace_role"]
          user_id: string
          workspace_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["workspace_role"]
          user_id: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["workspace_role"]
          user_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_members_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspaces: {
        Row: {
          created_at: string
          created_by: string
          id: string
          name: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by: string
          id?: string
          name: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string
          id?: string
          name?: string
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      accept_workspace_invite: { Args: { _token: string }; Returns: string }
      can_admin_workspace: { Args: { _workspace_id: string }; Returns: boolean }
      can_write_workspace: { Args: { _workspace_id: string }; Returns: boolean }
      create_workspace: { Args: { _name: string }; Returns: string }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      is_workspace_member: { Args: { _workspace_id: string }; Returns: boolean }
      workspace_role_of: {
        Args: { _user_id?: string; _workspace_id: string }
        Returns: Database["public"]["Enums"]["workspace_role"]
      }
    }
    Enums: {
      app_role: "admin" | "analyst" | "viewer"
      workspace_role: "owner" | "admin" | "analyst" | "viewer"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "analyst", "viewer"],
      workspace_role: ["owner", "admin", "analyst", "viewer"],
    },
  },
} as const
