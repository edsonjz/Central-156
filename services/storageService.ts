// ==============================================================================
// SERVIÇO DE STORAGE E COMPRESSÃO DE ARQUIVOS — SUPABASE STORAGE + FALLBACK
// - Comprime avatares para 160x160 WebP (~6-10 KB) e imagens de documentos para 1280px WebP.
// - Armazena binários nos buckets 'central156-avatars' e 'central156-documents' com Cache-Control longo,
//   evitando inflar Database Size / WAL do PostgreSQL com strings Base64 (+33% overhead).
// - Mantém cache em memória de Signed URLs (55 min) para zero requisições repetidas de download.
// - Fallback transparente para Base64 comprimido caso os buckets ainda não tenham sido criados.
// ==============================================================================

import { SupabaseClient } from '@supabase/supabase-js';
import { compressImage } from '../utils';

export const AVATAR_BUCKET = 'central156-avatars';
export const DOCUMENTS_BUCKET = 'central156-documents';
const STORAGE_URI_PREFIX = 'storage://';
const SIGNED_URL_TTL_SECONDS = 3600; // 1 hora
const SIGNED_URL_CACHE_MS = 50 * 60 * 1000; // 50 minutos em memória

const signedUrlMemoryCache = new Map<string, { url: string; expiresAt: number }>();
let avatarBucketAvailable: boolean | null = null;
let docsBucketAvailable: boolean | null = null;

export const clearStorageUrlCache = () => {
  signedUrlMemoryCache.clear();
};

const dataUrlToBlob = (dataUrl: string): { blob: Blob; mimeType: string; ext: string } => {
  const [meta, base64] = dataUrl.split(',');
  const mimeMatch = meta.match(/data:([^;]+);base64/);
  const mimeType = mimeMatch ? mimeMatch[1] : 'image/webp';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const ext = mimeType.includes('webp') ? 'webp' : mimeType.includes('png') ? 'png' : 'jpg';
  return { blob: new Blob([bytes], { type: mimeType }), mimeType, ext };
};

const sanitizeFileName = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'documento';

/**
 * Comprime e envia avatar do operador (160x160 WebP qualidade 0.78 => ~6-10 KB).
 * Se o bucket 'central156-avatars' existir, grava no Storage com cache HTTP de 1 ano
 * e retorna a URL pública compacta; caso contrário, retorna o Data URL WebP comprimido.
 */
export const uploadOptimizedAvatar = async (
  supabase: SupabaseClient | null,
  registration: string,
  file: File
): Promise<string> => {
  const cleanReg = String(registration || '').trim() || 'op';
  const compressedDataUrl = await compressImage(file, 160, 160, 0.78);

  if (!supabase || avatarBucketAvailable === false) {
    return compressedDataUrl;
  }

  try {
    const { blob, mimeType, ext } = dataUrlToBlob(compressedDataUrl);
    const objectPath = `avatars/${cleanReg}.${ext}`;

    const { error } = await supabase.storage.from(AVATAR_BUCKET).upload(objectPath, blob, {
      contentType: mimeType,
      cacheControl: '31536000',
      upsert: true
    });

    if (error) {
      if (
        String(error.message || '').toLowerCase().includes('bucket not found') ||
        (error as any).statusCode === '404'
      ) {
        avatarBucketAvailable = false;
      }
      return compressedDataUrl;
    }

    avatarBucketAvailable = true;
    const { data } = supabase.storage.from(AVATAR_BUCKET).getPublicUrl(objectPath);
    // Bust cache apenas quando a foto é efetivamente trocada
    return `${data.publicUrl}?v=${Date.now()}`;
  } catch {
    return compressedDataUrl;
  }
};

/**
 * Otimiza documentos (comprimindo imagens JPG/PNG de atestados para WebP 1280px,
 * reduzindo ~2.4 MB para ~90 KB) e envia ao bucket privado 'central156-documents'.
 * Retorna URI 'storage://central156-documents/<path>' (~80 bytes no Postgres) ou fallback Data URL.
 */
export const uploadOptimizedDocument = async (
  supabase: SupabaseClient | null,
  registration: string,
  file: File
): Promise<{ url: string; type: string }> => {
  const cleanReg = String(registration || '').trim() || 'geral';
  const isImage = file.type.startsWith('image/');

  let uploadBlob: Blob = file;
  let contentType = file.type || 'application/pdf';
  let finalExt = (file.name.split('.').pop() || 'pdf').toLowerCase();
  let fallbackDataUrl: string | null = null;

  if (isImage) {
    try {
      fallbackDataUrl = await compressImage(file, 1280, 1280, 0.8);
      const converted = dataUrlToBlob(fallbackDataUrl);
      uploadBlob = converted.blob;
      contentType = converted.mimeType;
      finalExt = converted.ext;
    } catch {
      // Mantém arquivo original se falhar compressão
    }
  }

  if (supabase && docsBucketAvailable !== false) {
    try {
      const baseName = sanitizeFileName(file.name.replace(/\.[^.]+$/, ''));
      const objectPath = `${cleanReg}/${Date.now()}_${baseName}.${finalExt}`;

      const { error } = await supabase.storage.from(DOCUMENTS_BUCKET).upload(objectPath, uploadBlob, {
        contentType,
        cacheControl: '31536000',
        upsert: false
      });

      if (!error) {
        docsBucketAvailable = true;
        return {
          url: `${STORAGE_URI_PREFIX}${DOCUMENTS_BUCKET}/${objectPath}`,
          type: finalExt.toUpperCase()
        };
      }

      if (
        String(error.message || '').toLowerCase().includes('bucket not found') ||
        (error as any).statusCode === '404'
      ) {
        docsBucketAvailable = false;
      }
    } catch {
      // Prossegue para fallback Data URL abaixo
    }
  }

  if (fallbackDataUrl) {
    return { url: fallbackDataUrl, type: finalExt.toUpperCase() };
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => resolve(e.target?.result as string);
    reader.onerror = () => reject(new Error('Falha ao ler arquivo'));
    reader.readAsDataURL(file);
  });

  return { url: dataUrl, type: finalExt.toUpperCase() };
};

export const isStorageDocumentUri = (url?: string | null): boolean =>
  Boolean(url && url.startsWith(STORAGE_URI_PREFIX));

const parseStorageUri = (uri: string): { bucket: string; objectPath: string } | null => {
  if (!uri.startsWith(STORAGE_URI_PREFIX)) return null;
  const rest = uri.slice(STORAGE_URI_PREFIX.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx <= 0) return null;
  return {
    bucket: rest.slice(0, slashIdx),
    objectPath: rest.slice(slashIdx + 1)
  };
};

/**
 * Resolve URL de documento:
 * - Para documentos legados em Base64 ('data:...'), retorna imediatamente sem rede.
 * - Para documentos no Supabase Storage ('storage://...'), reutiliza Signed URL em cache (50 min).
 */
export const resolveDocumentDownloadUrl = async (
  supabase: SupabaseClient | null,
  rawUrl: string
): Promise<string> => {
  if (!isStorageDocumentUri(rawUrl) || !supabase) {
    return rawUrl;
  }

  const cached = signedUrlMemoryCache.get(rawUrl);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.url;
  }

  const parsed = parseStorageUri(rawUrl);
  if (!parsed) return rawUrl;

  const { data, error } = await supabase.storage
    .from(parsed.bucket)
    .createSignedUrl(parsed.objectPath, SIGNED_URL_TTL_SECONDS);

  if (!error && data?.signedUrl) {
    signedUrlMemoryCache.set(rawUrl, {
      url: data.signedUrl,
      expiresAt: Date.now() + SIGNED_URL_CACHE_MS
    });
    return data.signedUrl;
  }

  return rawUrl;
};

export const removeStorageDocumentIfApplicable = async (
  supabase: SupabaseClient | null,
  rawUrl?: string | null
): Promise<void> => {
  if (!supabase || !rawUrl || !isStorageDocumentUri(rawUrl)) return;
  const parsed = parseStorageUri(rawUrl);
  if (!parsed) return;
  signedUrlMemoryCache.delete(rawUrl);
  try {
    await supabase.storage.from(parsed.bucket).remove([parsed.objectPath]);
  } catch {
    // Ignora falha silenciosa na limpeza do objeto
  }
};
