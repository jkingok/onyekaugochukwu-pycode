/// <reference types="vite/client" />
declare module 'virtual:csharpcode-assets' {
  export const files: Record<string, { gz: boolean; url?: string; load?: () => Promise<string> }>;
}
declare module 'virtual:csharpcode-asset/*' {
  const b64: string;
  export default b64;
}
