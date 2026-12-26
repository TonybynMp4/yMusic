/** The line a page or list shows in place of its content when it has none. */
export function Empty({ text }: { text: string }) {
  return <p className="px-3 py-24 text-center text-sm text-muted-foreground">{text}</p>;
}
