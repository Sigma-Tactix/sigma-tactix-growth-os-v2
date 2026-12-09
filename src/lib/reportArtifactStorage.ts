import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  ArtifactRenderResult,
  CachedReportArtifact,
  ReportArtifactRepository,
} from './reportArtifactPipeline.js';

const VAULT_FILES_BUCKET = 'vault-files';
const HASH_PATTERN = /^[a-f0-9]{16,128}$/i;

export interface StoredReportArtifactMeta {
  artifactHash: string;
  workspaceId: string;
  snapshotId: string;
  format: CachedReportArtifact['format'];
  mime: string;
  filename: string;
  byteSize: number;
  createdAt: string;
}

export function isValidArtifactHash(hash: string): boolean {
  return HASH_PATTERN.test(hash);
}

function reportStoragePaths(workspaceId: string, artifactHash: string) {
  const prefix = `${workspaceId}/reports/${artifactHash}`;
  return {
    binaryPath: `${prefix}.bin`,
    metaPath: `${prefix}.meta.json`,
  };
}

/**
 * Store a rendered report artifact in the in-memory repository and persist
 * a copy in the workspace-scoped Supabase `vault-files` Storage bucket so
 * cross-instance serverless downloads on Vercel succeed reliably.
 */
export async function persistReportArtifact(params: {
  repository: ReportArtifactRepository;
  artifact: ArtifactRenderResult;
  workspaceId: string;
  snapshotId: string;
  sb?: SupabaseClient | null;
}): Promise<CachedReportArtifact> {
  const cached = params.repository.storeArtifact(
    params.artifact,
    params.workspaceId,
    params.snapshotId,
  );

  if (!params.sb || !params.workspaceId || !isValidArtifactHash(params.artifact.artifactHash)) {
    return cached;
  }

  const { binaryPath, metaPath } = reportStoragePaths(
    params.workspaceId,
    params.artifact.artifactHash,
  );

  const meta: StoredReportArtifactMeta = {
    artifactHash: cached.artifactHash,
    workspaceId: cached.workspaceId,
    snapshotId: cached.snapshotId,
    format: cached.format,
    mime: cached.mime,
    filename: cached.filename,
    byteSize: cached.byteSize,
    createdAt: cached.createdAt,
  };

  try {
    const [{ error: binErr }, { error: metaErr }] = await Promise.all([
      params.sb.storage
        .from(VAULT_FILES_BUCKET)
        .upload(binaryPath, cached.buffer, { contentType: cached.mime, upsert: true }),
      params.sb.storage
        .from(VAULT_FILES_BUCKET)
        .upload(metaPath, Buffer.from(JSON.stringify(meta), 'utf8'), {
          contentType: 'application/json',
          upsert: true,
        }),
    ]);
    if (binErr || metaErr) {
      console.warn(
        'Supabase vault-files report artifact upload failed; falling back to memory cache:',
        binErr?.message || metaErr?.message,
      );
    }
  } catch (err) {
    console.warn('Supabase vault-files report artifact upload threw; falling back to memory cache:', err);
  }

  return cached;
}

/**
 * Resolve a report artifact for the requesting workspace, checking the fast
 * in-memory repository first and falling back to Supabase `vault-files`.
 */
export async function loadReportArtifactForWorkspace(params: {
  repository: ReportArtifactRepository;
  artifactHash: string;
  workspaceId: string;
  sb?: SupabaseClient | null;
}): Promise<
  | { status: 'found'; artifact: CachedReportArtifact }
  | { status: 'forbidden'; error: string }
  | { status: 'not_found'; error: string }
> {
  const memoryLookup = params.repository.getArtifactForWorkspace(
    params.artifactHash,
    params.workspaceId,
  );
  if (memoryLookup.status !== 'not_found') {
    return memoryLookup;
  }

  if (!params.sb || !params.workspaceId || !isValidArtifactHash(params.artifactHash)) {
    return memoryLookup;
  }

  const { binaryPath, metaPath } = reportStoragePaths(params.workspaceId, params.artifactHash);

  try {
    const [{ data: metaBlob, error: metaErr }, { data: binBlob, error: binErr }] = await Promise.all([
      params.sb.storage.from(VAULT_FILES_BUCKET).download(metaPath),
      params.sb.storage.from(VAULT_FILES_BUCKET).download(binaryPath),
    ]);

    if (metaErr || binErr || !metaBlob || !binBlob) {
      return memoryLookup;
    }

    const meta = JSON.parse(await metaBlob.text()) as StoredReportArtifactMeta;
    if (meta.workspaceId !== params.workspaceId) {
      return {
        status: 'forbidden',
        error: `Forbidden: Cross-client download denied. Artifact belongs to workspace ${meta.workspaceId}.`,
      };
    }

    const buffer = Buffer.from(await binBlob.arrayBuffer());
    const digest = crypto.createHash('sha256').update(buffer).digest('hex');
    if (digest !== params.artifactHash) {
      return { status: 'not_found', error: 'Stored report artifact failed integrity verification.' };
    }

    const restored = params.repository.storeArtifact(
      {
        format: meta.format,
        mime: meta.mime,
        filename: meta.filename,
        buffer,
        byteSize: buffer.byteLength,
        artifactHash: params.artifactHash,
        metadata: {},
      },
      meta.workspaceId,
      meta.snapshotId,
    );

    return { status: 'found', artifact: restored };
  } catch (err) {
    console.warn('Supabase vault-files report artifact download failed:', err);
    return memoryLookup;
  }
}
