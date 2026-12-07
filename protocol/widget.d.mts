export const WIDGET_FILE: string;
export const WIDGET_DISPLAY_KEY: string;
export const WIDGET_READ_KEY: string;
export const WIDGET_MAX_BYTES: number;
export const WIDGET_KEY_PATTERN: RegExp;
export const widgetLayouts: readonly ['list', 'thumbnails', 'text-image', 'image-text'];
export type WidgetContent = { title: string } & (
  { layout: 'list' | 'thumbnails'; items: { text: string; image?: string }[] } |
  { layout: 'text-image' | 'image-text'; text: string; image?: string }
);
export function parseWidget(value: unknown): WidgetContent;
export function widgetDisplay(widget: WidgetContent | null, images?: boolean): string[];
