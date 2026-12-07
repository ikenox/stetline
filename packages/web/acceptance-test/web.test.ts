import { describe, test } from 'vitest';

// These run against the real app server in a browser (Playwright), which is not set up yet.
describe('Web UI', () => {
  test.todo(
    'REQ-WEB-DIFF-VIEW: shows two line-number columns, colored changes and full hunk headers',
  );
  test.todo('REQ-WEB-LAYOUT: switches between unified and split layouts');
  test.todo('REQ-WEB-FILE-NAV: lists files with their progress');
  test.todo('REQ-WEB-REFRESH: reloads the review');
  test.todo('REQ-WEB-LINE-VISUAL: shows reviewed, unreviewed and untrackable lines apart');
  test.todo('REQ-WEB-CLICK: toggles a line on click and a range on shift-click');
  test.todo('REQ-WEB-HUNK-CONTROL: toggles a whole hunk from its header');
  test.todo('REQ-WEB-COMMENT: writes comments on a range and sends them');
  test.todo('REQ-WEB-NO-ADAPTER: shows how to have the agent fetch comments without an adapter');
  test.todo('REQ-WEB-SESSION-ENDED: shows that the session ended and stops accepting input');
});
