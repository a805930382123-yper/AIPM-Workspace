export type DemoMode = 'monthly' | 'stock' | 'walkthrough';
export type DemoScript = { mode: DemoMode; steps: string[] };
export type DemoRequest = { runId: string; revision: string };
export type DemoPreview = { mode: DemoMode; html: string };
export type DemoFileRequest = DemoRequest & { format: 'html' | 'zip' };
