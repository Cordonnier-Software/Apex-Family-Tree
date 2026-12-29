/**
 * Where an intake item's source file is now (#112): still staged, or handed to
 * the source artifact at commit.
 */
import fs from 'fs';
import path from 'path';
import { ArtifactRepository } from '../../repositories/ArtifactRepository.js';
import type { IntakeItem } from '../../types/intake.js';

export interface SourceFile {
  path: string;
  name: string;
  mime_type: string;
}

export function findSourceFile(item: IntakeItem): SourceFile | null {
  let file: SourceFile | null = null;

  if (item.source_file_path) {
    file = {
      path: item.source_file_path,
      name: item.source_file_original_name ?? path.basename(item.source_file_path),
      mime_type: item.source_file_mime_type ?? 'application/octet-stream',
    };
  } else if (item.source_artifact_id) {
    const artifacts = new ArtifactRepository();
    // findById hides a deleted artifact, whose file should not resurface here.
    const primary = artifacts.findById(item.source_artifact_id) && artifacts.findPrimaryFile(item.source_artifact_id);
    if (primary && primary.storage_provider === 'local') {
      file = {
        path: primary.storage_path,
        name: primary.original_filename ?? path.basename(primary.storage_path),
        mime_type: primary.mime_type ?? 'application/octet-stream',
      };
    }
  }

  return file && fs.existsSync(file.path) ? { ...file, path: path.resolve(file.path) } : null;
}

/** What the panel needs to know about the file. Never its path. */
export function withSourcePreview(item: IntakeItem): IntakeItem & { source_preview: Omit<SourceFile, 'path'> | null } {
  const file = findSourceFile(item);
  return { ...item, source_preview: file && { name: file.name, mime_type: file.mime_type } };
}

/** Types a browser can show without running anything in them. */
const INLINE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf']);

export function dispositionFor(mimeType: string): 'inline' | 'attachment' {
  return INLINE_TYPES.has(mimeType) ? 'inline' : 'attachment';
}
