import type { File, Row } from '@kaiko/api';
import { For, Index } from 'solid-js';

type Props = {
  readonly file: File;
  /** The row a shift-click extends a range from, if it is in this file. */
  readonly anchorRow: number | undefined;
  onRowClick(row: number, shift: boolean): void;
  onHunkToggle(hunk: number): void;
};

const sign = (row: Row): string => (row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' ');

/** A file's diff in the unified layout: two line-number columns, the sign and the text. */
export const DiffView = (props: Props) => (
  <section class="diff">
    <h2 class="file-header">
      {props.file.path}
      <span class="progress">
        {props.file.progress.reviewed}/{props.file.progress.total}
      </span>
    </h2>
    <table>
      <colgroup>
        <col class="mark" />
        <col class="line" />
        <col class="line" />
        <col />
      </colgroup>
      <For each={props.file.hunks}>
        {(hunk, hunkIndex) => (
          <tbody>
            <tr class="hunk">
              <td colSpan={4}>
                <button type="button" onClick={() => props.onHunkToggle(hunkIndex())}>
                  Toggle hunk
                </button>
                <code>{hunk.header}</code>
              </td>
            </tr>
            <Index each={props.file.rows.slice(hunk.firstRow, hunk.firstRow + hunk.rowCount)}>
              {(row, offset) => {
                const index = () => hunk.firstRow + offset;
                return (
                  <tr
                    classList={{
                      [row().kind]: true,
                      reviewed: row().reviewed,
                      untrackable: !row().trackable,
                      checkable: row().checkable,
                      anchor: props.anchorRow === index(),
                    }}
                    onClick={(event) => {
                      if (row().checkable) {
                        props.onRowClick(index(), event.shiftKey);
                      }
                    }}
                  >
                    <td class="mark">{row().reviewed ? '✓' : row().trackable ? '' : '?'}</td>
                    <td class="line">{row().oldLine ?? ''}</td>
                    <td class="line">{row().newLine ?? ''}</td>
                    <td class="text">
                      <code>
                        {sign(row())}
                        {row().text}
                      </code>
                    </td>
                  </tr>
                );
              }}
            </Index>
          </tbody>
        )}
      </For>
    </table>
  </section>
);
