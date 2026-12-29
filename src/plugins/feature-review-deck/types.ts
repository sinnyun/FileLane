export interface ReviewPageSlot {
  id: string;
  groupKey: string;
  title: string;
  enabled: boolean;
  activePath: string;
  versions: string[];
}

export interface ReviewDeckService {
  isOpen(): boolean;
  openPanel(): void;
  closePanel(): void;
  togglePanel(): void;
  subscribe(listener: () => void): () => void;
}

declare module 'cordis' {
  interface Context {
    reviewDeck?: ReviewDeckService;
  }
}
