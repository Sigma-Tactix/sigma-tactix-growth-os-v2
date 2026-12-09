import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ReportArtifactRepository, type ArtifactRenderResult } from './reportArtifactPipeline.js';
import { loadReportArtifactForWorkspace, persistReportArtifact } from './reportArtifactStorage.js';

function createFakeStorageSupabase() {
  const objects = new Map<string, Buffer>();
  return {
    objects,
    storage: {
      from: (_bucket: string) => ({
        upload: async (path: string, data: Buffer) => {
          objects.set(path, Buffer.from(data));
          return { data: { path }, error: null };
        },
        download: async (path: string) => {
          const found = objects.get(path);
          if (!found) return { data: null, error: { message: 'Object not found' } };
          return {
            data: new Blob([new Uint8Array(found)]),
            error: null,
          };
        },
      }),
    },
  };
}

function makeSampleArtifact(content: string): ArtifactRenderResult {
  const buffer = Buffer.from(content, 'utf8');
  const artifactHash = crypto.createHash('sha256').update(buffer).digest('hex');
  return {
    format: 'pdf',
    mime: 'application/pdf',
    filename: 'executive-report.pdf',
    buffer,
    byteSize: buffer.byteLength,
    artifactHash,
    metadata: {},
  };
}

describe('reportArtifactStorage', () => {
  it('persists artifacts to vault-files and restores them on a cold repository instance', async () => {
    const sb = createFakeStorageSupabase();
    const writerRepo = new ReportArtifactRepository();
    const artifact = makeSampleArtifact('%PDF-1.4\nSample Report');

    await persistReportArtifact({
      repository: writerRepo,
      artifact,
      workspaceId: '11111111-1111-4111-8111-111111111111',
      snapshotId: 'snap-1',
      sb: sb as any,
    });

    // Simulate a separate serverless instance with an empty in-memory cache
    const coldReaderRepo = new ReportArtifactRepository();
    const loaded = await loadReportArtifactForWorkspace({
      repository: coldReaderRepo,
      artifactHash: artifact.artifactHash,
      workspaceId: '11111111-1111-4111-8111-111111111111',
      sb: sb as any,
    });

    expect(loaded.status).toBe('found');
    if (loaded.status === 'found') {
      expect(loaded.artifact.filename).toBe('executive-report.pdf');
      expect(loaded.artifact.buffer.toString('utf8')).toBe('%PDF-1.4\nSample Report');
    }
  });

  it('denies cross-workspace downloads from storage and rejects invalid hashes', async () => {
    const sb = createFakeStorageSupabase();
    const writerRepo = new ReportArtifactRepository();
    const artifact = makeSampleArtifact('%PDF-1.4\nPrivate Report');

    await persistReportArtifact({
      repository: writerRepo,
      artifact,
      workspaceId: '11111111-1111-4111-8111-111111111111',
      snapshotId: 'snap-2',
      sb: sb as any,
    });

    const coldReaderRepo = new ReportArtifactRepository();
    const foreign = await loadReportArtifactForWorkspace({
      repository: coldReaderRepo,
      artifactHash: artifact.artifactHash,
      workspaceId: '22222222-2222-4222-8222-222222222222',
      sb: sb as any,
    });
    expect(foreign.status).toBe('not_found');

    const traversal = await loadReportArtifactForWorkspace({
      repository: coldReaderRepo,
      artifactHash: '../etc/passwd',
      workspaceId: '11111111-1111-4111-8111-111111111111',
      sb: sb as any,
    });
    expect(traversal.status).toBe('not_found');
  });
});
