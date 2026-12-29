import type { PublicArchiveService, PublicArchiveTab } from '@shared/publicArchive';

export type { PublicArchiveService, PublicArchiveTab };

declare module 'cordis' {
  interface Context {
    publicArchive?: PublicArchiveService;
  }
}
