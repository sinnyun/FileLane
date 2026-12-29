export interface OrderItemRow {
  id: string;
  enabled: boolean;
  name: string;
  widthMm: number;
  heightMm: number;
  quantity: number;
  unit: string;
  material: string;
  note: string;
  productionFiles: string[];
  previewScreenshots: string[];
  convertToCurves: boolean;
  autoAnnotate: boolean;
}

export interface OrderPackService {
  isOpen(): boolean;
  openPanel(): void;
  closePanel(): void;
  togglePanel(): void;
  subscribe(listener: () => void): () => void;
}

declare module 'cordis' {
  interface Context {
    orderPack?: OrderPackService;
  }
}
