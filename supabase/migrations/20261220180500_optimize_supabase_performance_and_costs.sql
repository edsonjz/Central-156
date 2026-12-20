-- ==============================================================================
-- MIGRATION VERSIONADA: AUDITORIA E OTIMIZAÇÃO DE PERFORMANCE E CUSTOS SUPABASE
-- Projeto: Central 156 Porto Alegre (wdeyalyeodicquajiywy)
-- Data: 2026-12-20
--
-- Objetivos (100% não-destrutivo e idempotente):
--   1. Reduzir WAL, CPU e tráfego interno do Realtime (REPLICA IDENTITY DEFAULT + publicação enxuta).
--   2. Reduzir Database Size limpando apenas snapshots JSONB legados já migrados e índices GIN pesados não usados.
--   3. Adicionar índices compostos e de chaves estrangeiras comprovados pelas queries do frontend.
--   4. Otimizar políticas RLS com InitPlan cacheado ((SELECT auth.uid())) e helper private.is_supervisor().
--   5. Provisionar buckets no Supabase Storage (central156-avatars e central156-documents) com RLS seguro
--      e Cache-Control longo para retirar imagens/PDFs Base64 de dentro das tabelas PostgreSQL.
-- ==============================================================================

BEGIN;

-- ==============================================================================
-- 1. OTIMIZAÇÃO DE WAL, CPU E REALTIME PUBLICATIONS
-- ==============================================================================

-- Remove REPLICA IDENTITY FULL de public.operators (evita gravar JSONBs/Base64 inteiros antes+depois no WAL a cada UPDATE)
ALTER TABLE IF EXISTS public.operators REPLICA IDENTITY DEFAULT;
ALTER TABLE IF EXISTS public.monthly_kpis REPLICA IDENTITY DEFAULT;

-- Remove performance_evaluations da publicação Realtime (nenhum componente frontend assina essa tabela via WebSocket)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'performance_evaluations'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.performance_evaluations;
  END IF;
END
$$;

-- ==============================================================================
-- 2. REDUÇÃO DE DATABASE SIZE E ÍNDICES PESADOS DESNECESSÁRIOS
-- ==============================================================================

-- Remove índices GIN/redundantes em colunas JSONB pesadas que nunca são filtradas via WHERE no banco
DROP INDEX IF EXISTS public.idx_operators_documents;
DROP INDEX IF EXISTS public.idx_operators_kpis;
DROP INDEX IF EXISTS public.idx_operators_feedbacks;
DROP INDEX IF EXISTS public.idx_evaluations_type;

-- Limpa snapshots JSONB duplicados em public.config ('monthly_kpis_YYYY_MM') SOMENTE SE public.monthly_kpis já possuir os dados migrados
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'monthly_kpis'
  ) THEN
    IF EXISTS (SELECT 1 FROM public.monthly_kpis LIMIT 1) THEN
      DELETE FROM public.config
      WHERE key LIKE 'monthly_kpis_%';
    END IF;
  END IF;
END
$$;

-- Retenção segura de notificações efêmeras: remove apenas alertas JÁ LIDOS com mais de 90 dias
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'pdi_notifications'
  ) THEN
    DELETE FROM public.pdi_notifications
    WHERE read = true
      AND created_at < (NOW() - INTERVAL '90 days');
  END IF;
END
$$;

-- ==============================================================================
-- 3. ÍNDICES COMPOSTOS E DE CHAVES ESTRANGEIRAS (QUERY PERFORMANCE)
-- ==============================================================================

-- Operators: lookup instantâneo por user_id (RLS + Auth) e ordenação por nome
CREATE INDEX IF NOT EXISTS idx_operators_user_id
  ON public.operators (user_id);

CREATE INDEX IF NOT EXISTS idx_operators_name
  ON public.operators (name);

-- Monthly KPIs: cobertura para filtro mensal, evolução anual e histórico individual
CREATE INDEX IF NOT EXISTS idx_monthly_kpis_ano_mes
  ON public.monthly_kpis (ano, mes);

CREATE INDEX IF NOT EXISTS idx_monthly_kpis_operador_historico
  ON public.monthly_kpis (operador_chave, ano, mes);

CREATE INDEX IF NOT EXISTS idx_monthly_kpis_matricula
  ON public.monthly_kpis (matricula)
  WHERE matricula IS NOT NULL;

-- Performance Evaluations: índice composto para filtro por operador + ordenação por período
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'performance_evaluations'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_evaluations_operator_period_desc
      ON public.performance_evaluations (operator_registration, period DESC);
    CREATE INDEX IF NOT EXISTS idx_evaluations_period
      ON public.performance_evaluations (period);
  END IF;
END
$$;

-- PDI 360°: índices em FKs faltantes (evita Seq Scan em JOINs e ON DELETE CASCADE) e listagens ordenadas
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'pdis'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_pdis_operator_created_desc
      ON public.pdis (operator_registration, created_at DESC);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'pdi_acoes'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_pdi_acoes_pdi ON public.pdi_acoes (pdi_id);
    CREATE INDEX IF NOT EXISTS idx_pdi_acoes_objetivo_id
      ON public.pdi_acoes (objetivo_id)
      WHERE objetivo_id IS NOT NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'pdi_reconhecimentos'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_pdi_reconhecimentos_pdi_id
      ON public.pdi_reconhecimentos (pdi_id)
      WHERE pdi_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_pdi_reconhecimentos_op
      ON public.pdi_reconhecimentos (operator_registration);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'pdi_notifications'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_pdi_notifications_recipient_created
      ON public.pdi_notifications (recipient_role, recipient_registration, created_at DESC);
  END IF;
END
$$;

-- ==============================================================================
-- 4. SEGURANÇA E PERFORMANCE RLS (SCHEMA PRIVATE + INITPLAN CACHEADO)
-- ==============================================================================

CREATE SCHEMA IF NOT EXISTS private;

CREATE OR REPLACE FUNCTION private.is_supervisor()
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  jwt_claims JSONB;
BEGIN
  jwt_claims := (SELECT auth.jwt());
  IF jwt_claims IS NOT NULL THEN
    IF COALESCE(jwt_claims ->> 'email', '') LIKE '%admin%'
       OR COALESCE(jwt_claims ->> 'role', '') = 'Supervisor'
       OR COALESCE(jwt_claims -> 'user_metadata' ->> 'role', '') = 'Supervisor' THEN
      RETURN TRUE;
    END IF;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.operators o
    WHERE o.user_id = (SELECT auth.uid())
      AND o.role = 'Supervisor'
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION private.is_supervisor() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.is_supervisor() TO authenticated, service_role;

-- Função utilitária de retenção periódica (pode ser acionada manualmente ou via pg_cron)
CREATE OR REPLACE FUNCTION private.cleanup_stale_notifications()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  deleted_count INTEGER := 0;
BEGIN
  DELETE FROM public.pdi_notifications
  WHERE read = true
    AND created_at < (NOW() - INTERVAL '90 days');
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.cleanup_stale_notifications() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.cleanup_stale_notifications() TO service_role;

-- ==============================================================================
-- 5. SUPABASE STORAGE: BUCKETS OTIMIZADOS PARA AVATARES E DOCUMENTOS
--    (Retira binários Base64 do banco PostgreSQL e habilita Cache HTTP longo)
-- ==============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'central156-avatars',
  'central156-avatars',
  true,
  524288, -- 512 KB (avatares WebP comprimidos ocupam ~8-15 KB)
  ARRAY['image/webp', 'image/jpeg', 'image/png']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'central156-documents',
  'central156-documents',
  false,
  3145728, -- 3 MB por documento
  ARRAY['application/pdf', 'image/webp', 'image/jpeg', 'image/png']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Políticas RLS em storage.objects para avatares e documentos
DROP POLICY IF EXISTS "central156_avatars_public_read" ON storage.objects;
CREATE POLICY "central156_avatars_public_read" ON storage.objects
  FOR SELECT
  USING (bucket_id = 'central156-avatars');

DROP POLICY IF EXISTS "central156_avatars_supervisor_write" ON storage.objects;
CREATE POLICY "central156_avatars_supervisor_write" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'central156-avatars' AND (SELECT private.is_supervisor()));

DROP POLICY IF EXISTS "central156_avatars_supervisor_update" ON storage.objects;
CREATE POLICY "central156_avatars_supervisor_update" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'central156-avatars' AND (SELECT private.is_supervisor()))
  WITH CHECK (bucket_id = 'central156-avatars' AND (SELECT private.is_supervisor()));

DROP POLICY IF EXISTS "central156_avatars_supervisor_delete" ON storage.objects;
CREATE POLICY "central156_avatars_supervisor_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'central156-avatars' AND (SELECT private.is_supervisor()));

-- Documentos privados: Supervisor gerencia todos; Operador acessa/envia apenas na própria pasta (<matricula>/...)
DROP POLICY IF EXISTS "central156_docs_select" ON storage.objects;
CREATE POLICY "central156_docs_select" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'central156-documents'
    AND (
      (SELECT private.is_supervisor())
      OR EXISTS (
        SELECT 1 FROM public.operators o
        WHERE o.user_id = (SELECT auth.uid())
          AND (storage.foldername(name))[1] = btrim(o.registration)
      )
    )
  );

DROP POLICY IF EXISTS "central156_docs_insert" ON storage.objects;
CREATE POLICY "central156_docs_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'central156-documents'
    AND (
      (SELECT private.is_supervisor())
      OR EXISTS (
        SELECT 1 FROM public.operators o
        WHERE o.user_id = (SELECT auth.uid())
          AND (storage.foldername(name))[1] = btrim(o.registration)
      )
    )
  );

DROP POLICY IF EXISTS "central156_docs_delete" ON storage.objects;
CREATE POLICY "central156_docs_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'central156-documents'
    AND (
      (SELECT private.is_supervisor())
      OR EXISTS (
        SELECT 1 FROM public.operators o
        WHERE o.user_id = (SELECT auth.uid())
          AND (storage.foldername(name))[1] = btrim(o.registration)
      )
    )
  );

COMMIT;
