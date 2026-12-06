export function getCurrentWindow() {
  return {
    setTitle: async (title: string) => {
      document.title = title;
    },
    close: async () => {
      window.close();
    },
    isFullscreen: async () => Boolean(document.fullscreenElement),
    onResized: async (cb: () => void) => {
      const handler = () => cb();
      window.addEventListener("resize", handler);
      return () => window.removeEventListener("resize", handler);
    },
  };
}
