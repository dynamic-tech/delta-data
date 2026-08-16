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
          status: string
          user_id: string
        }
        Insert: {
          created_at?: string
          credential_hint?: string | null
          id?: string
          label: string
          provider: string
          region?: string | null
          status?: string
          user_id: string
        }
        Update: {
          created_at?: string
          credential_hint?: string | null
          id?: string
          label?: string
          provider?: string
          region?: string | null
          status?: string
          user_id?: string
        }
        Relationships: []
      }
      cloud_credentials: {
        Row: {
          connection_id: string
          created_at: string
          id: string
          payload: Json
          user_id: string
        }
        Insert: {
          connection_id: string
          created_at?: string
          id?: string
          payload: Json
          user_id: string
        }
        Update: {
          connection_id?: string
          created_at?: string
          id?: string
          payload?: Json
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cloud_credentials_connection_id_fkey"
            columns: ["connection_id"]
            isOneToOne: true
            referencedRelation: "cloud_connections"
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
        }
        Insert: {
          cleaning_proposals?: Json
          column_stats: Json
          created_at?: string
          dataset_id: string
          id?: string
          quality_issues?: Json
          user_id: string
        }
        Update: {
          cleaning_proposals?: Json
          column_stats?: Json
          created_at?: string
          dataset_id?: string
          id?: string
          quality_issues?: Json
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "dataset_profiles_dataset_id_fkey"
            columns: ["dataset_id"]
            isOneToOne: false
            referencedRelation: "datasets"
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
        }
        Relationships: [
          {
            foreignKeyName: "datasets_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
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
        }
        Insert: {
          content: string
          created_at?: string
          filename: string
          id?: string
          kind: string
          plan_id: string
          user_id: string
        }
        Update: {
          content?: string
          created_at?: string
          filename?: string
          id?: string
          kind?: string
          plan_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "generated_artifacts_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "architecture_plans"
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
        }
        Relationships: [
          {
            foreignKeyName: "load_run_events_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "load_runs"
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
        ]
      }
      messages: {
        Row: {
          ai_message_id: string | null
          created_at: string
          id: string
          parts: Json
          role: string
          thread_id: string
          user_id: string
        }
        Insert: {
          ai_message_id?: string | null
          created_at?: string
          id?: string
          parts: Json
          role: string
          thread_id: string
          user_id: string
        }
        Update: {
          ai_message_id?: string | null
          created_at?: string
          id?: string
          parts?: Json
          role?: string
          thread_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "messages_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "threads"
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
      threads: {
        Row: {
          created_at: string
          id: string
          title: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          title?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      [_ in never]: never
    }
    Enums: {
      [_ in never]: never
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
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
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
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
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
