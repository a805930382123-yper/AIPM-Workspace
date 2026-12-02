export function minuteSectionTitle(label: string, filename: string | null, index: number): string {
  return `${String(index + 1).padStart(2, '0')} / ${label}${filename ? ` · ${filename}` : ''}`;
}

export function mergeMinuteSections(sections: { label: string; filename: string | null; text: string }[]): string {
  return sections
    .map(({ label, filename, text }, index) => `## ${minuteSectionTitle(label, filename, index)}\n\n${text}`)
    .join('\n\n');
}
