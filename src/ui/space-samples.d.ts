declare module '*/guide/web/space-samples.js' {
  type Translate = (japanese: string, english: string) => string;
  export interface SpaceSample {
    id: 'dashboard' | 'schedule' | 'focus' | 'map';
    title: string;
    purpose: string;
    formats: import('./prompts').SpaceFormat[];
    space: import('../core/types').Space;
  }
  export function spaceSamples(t: Translate): SpaceSample[];
  export function sampleControls(sample: SpaceSample): import('./prompts').SpacePromptControl[];
  export function samplePreview(sample: SpaceSample, t: Translate): HTMLElement;
}
