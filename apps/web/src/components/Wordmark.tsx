/** Heapst@sh wordmark. The "a" renders as an inverse @ block; the accessible name stays Heapstash. */
export function Wordmark({ caret = false }: { caret?: boolean }) {
  return (
    <span className="wordmark" role="img" aria-label="Heapstash">
      <span aria-hidden="true">Heapst<span className="wordmark-at">@</span>sh{caret && <span className="caret" />}</span>
    </span>
  );
}
