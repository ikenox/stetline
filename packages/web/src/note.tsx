import type { Note } from '@stetline/api';
import { Show } from 'solid-js';

import { Body } from './thread';

/** When notes were posted, by the reader's clock, e.g. `Dec 26, 2:03 PM`. */
const TIME = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * A note of the agent's on the lines under it (REQ-WEB-NOTE): its text alone, as a group's summary,
 * lighter than a thread's card, as there is nothing to do about it.
 */
export const NoteView = (props: {
  readonly note: Note;
  readonly onOpenLink: (url: string) => void;
}) => (
  <div
    classList={{ note: true, outdated: props.note.outdated }}
    role="note"
    title={`Posted ${TIME.format(props.note.postedAt)}`}
  >
    <Show when={props.note.outdated}>
      <span class="tag" title="The lines it was posted on have changed since">
        May be out of date
      </span>
    </Show>
    <Body text={props.note.body} onOpenLink={props.onOpenLink} />
  </div>
);
