export {};
declare global {
  interface Window {
    echarts?: {
      init(element: HTMLElement, theme?: string, options?: { renderer?: "canvas" | "svg" }): {
        setOption(option: Record<string, unknown>, options?: { notMerge?: boolean; lazyUpdate?: boolean }): void;
        resize(): void;
        dispose(): void;
      };
    };
  }
}
