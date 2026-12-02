// Stand-in for `@lingui/core/macro` (aliased by esbuild.mjs): returns plain strings.
type Descriptor = { id?: string; message?: string };

function tag(first: TemplateStringsArray | Descriptor, values: unknown[]): string {
  if (Array.isArray(first) && 'raw' in first) {
    const s = first as unknown as TemplateStringsArray;
    return s.reduce(
      (acc, part, i) => acc + part + (i < values.length ? String(values[i]) : ''),
      ''
    );
  }
  const d = first as Descriptor;
  return d.message ?? d.id ?? '';
}

export const t = (first: TemplateStringsArray | Descriptor, ...values: unknown[]): string =>
  tag(first, values);
export const msg = t;
export const plural = (n: number, forms: Record<string, string>): string =>
  (forms[`=${n}`] ?? (n === 1 ? forms.one : forms.other) ?? forms.other ?? '').replace(
    '#',
    String(n)
  );
export const select = (v: string, forms: Record<string, string>): string =>
  forms[v] ?? forms.other ?? '';
