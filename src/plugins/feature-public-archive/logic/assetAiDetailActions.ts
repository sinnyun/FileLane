import { createContext } from 'react';

/** The archive workspace owns searches and modals; inspector contributions request actions here. */
export const AssetAiDetailActionsContext = createContext<{
  findSimilar: (entryId: string, mode: 'image' | import('@shared/protocol').AssetSimilarityFacet | 'semantic') => void;
  reviewEntry: (entryId: string, title: string) => void;
} | null>(null);
