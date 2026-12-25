import type { EngineInterface, RenderElement, RenderInputOf, RenderSurface } from 'claude-code';

// How a message the plugin sent from the Web UI is drawn in the session (REQ-PLUGIN-ROW): which
// file and lines it is about, at a glance. Only the row changes; the model reads the message as it
// was sent.

/** A comment or a reply, as its message's marker and what follows it tell. */
export type FeedbackMessage = {
  readonly kind: 'comment' | 'reply';
  /** The file and the lines, e.g. `src/a.ts:12-14`. */
  readonly where: string;
  /** The first line of what the reviewer wrote. */
  readonly summary: string;
  /** What follows the line after the marker, in Markdown: the excerpt and the comment, or the comment and the reply. */
  readonly body: string;
};

/** The marker's line (REQ-APP-COMMENT-MARKER): `<!-- stetline-feedback {...} -->`. */
const MARKER = /^<!-- stetline-feedback (\{.*\}) -->$/;

type Lines = readonly [number, number] | null;

const isLines = (value: unknown): value is Lines =>
  value === null ||
  (Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === 'number'));

const span = ([first, last]: readonly [number, number]): string =>
  first === last ? `${first}` : `${first}-${last}`;

/** `src/a.ts:2-3`: the new side's lines, or the old side's for lines that were removed. */
const whereOf = (path: string, newLines: Lines, oldLines: Lines): string =>
  newLines !== null
    ? `${path}:${span(newLines)}`
    : oldLines !== null
      ? `${path}:${span(oldLines)} (removed)`
      : path;

const markerOf = (line: string): Record<string, unknown> | undefined => {
  const json = MARKER.exec(line)?.[1];
  if (json === undefined) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value))
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Reads a message that carries Stetline's marker; undefined for any other text, which is then drawn
 * as it is. The line after the marker says, for the agent, what the message is and is not read;
 * neither is anything before the marker, such as the framing the engine put on the row.
 */
export const parseFeedback = (text: string): FeedbackMessage | undefined => {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => MARKER.test(line));
  const marker = markerOf(lines[at] ?? '');
  if (marker === undefined || lines[at + 1] === undefined) {
    return undefined;
  }
  const { kind, path, newLines, oldLines, summary } = marker;
  if (
    (kind !== 'comment' && kind !== 'reply') ||
    typeof path !== 'string' ||
    typeof summary !== 'string' ||
    !isLines(newLines) ||
    !isLines(oldLines)
  ) {
    return undefined;
  }
  return {
    kind,
    where: whereOf(path, newLines, oldLines),
    summary,
    body: lines
      .slice(at + 2)
      .join('\n')
      .trim(),
  };
};

/**
 * The row of a message the plugin sent. In the terminal, folded, one line: what it is, where, and
 * the first line of what the reviewer wrote; unfolded (ctrl+o), the message in full, as sent.
 * Elsewhere, a card: what it is and where, then what the reviewer wrote.
 *
 * A function declaration: the engine follows `$` into an imported function only as one.
 */
export function drawFeedback(
  $: EngineInterface,
  e: RenderInputOf<'UserMessage', RenderSurface>,
  message: FeedbackMessage,
): RenderElement | undefined {
  const title = `💬 ${message.kind === 'comment' ? 'Stetline comment' : 'Stetline reply'} · ${message.where}`;
  if (e.surface === 'terminal') {
    if (e.props.isExpanded) {
      return undefined;
    }
    const { Text } = $.ui.resolve(e);
    return (
      <Text dimColor wrap="truncate-end">
        {message.summary === '' ? title : `${title} — ${message.summary}`}
      </Text>
    );
  }
  const { Box, Text, Markdown } = $.ui.resolve(e);
  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1} gap={1}>
      <Text weight="semibold">{title}</Text>
      <Markdown text={message.body} />
    </Box>
  );
}
