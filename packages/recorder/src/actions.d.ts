/**
 * Copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

type Point = { x: number, y: number };

export type ActionName =
  'check' |
  'click' |
  'hover' |
  'closePage' |
  'fill' |
  'navigate' |
  'openPage' |
  'press' |
  'select' |
  'uncheck' |
  'setInputFiles' |
  'assertText' |
  'assertValue' |
  'assertChecked' |
  'assertVisible' |
  'assertSnapshot';

export type ActionBase = {
  name: ActionName,
  signals: Signal[],
  ariaSnapshot?: string,
  preconditionSelector?: string,
};

export type RankedSelector = {
  selector: string,
  // Playwright's own engine score: lower is stronger. Ordinal, comparable within one
  // action only. See zazu's docs/specs/weighted-locator-generation.md.
  score: number,
};

export type ActionWithSelector = ActionBase & {
  selector: string,
  // The scored candidate set for the element, strongest first. Undefined when the
  // recorder was started without selector collection.
  selectors?: RankedSelector[],
  submitter?: boolean,
  formId?: string,
  isInForm?: boolean,
  ref?: string,
  // Document-space center of the recorded element in its own frame (viewport
  // position plus scroll offset), read post-retarget. Absent when the element's
  // box has no area. On the base type: every locator-bearing action gets one.
  // See zazu's docs/specs/self-healing.md.
  point?: Point,
  // What the recorded element is, in human terms, and whether it is one of several
  // copies. Read with `point`, on the same element.
  fingerprint?: Fingerprint,
  // On a repeated element: selectors for the set of copies and for the element inside
  // one copy.
  collection?: Collection,
  // The popup the recorded element sits in. Absent when it sits in none.
  container?: PopupContainer,
};

export type FingerprintContext = { role: string, name: string };

export type Fingerprint = {
  role: string,
  name: string,
  tag: string,
  // The element's visible text, never a field's value. Capped at 100 characters.
  text?: string,
  // Fields: their label, else their placeholder.
  label?: string,
  // Up to 3: the nearest meaningful ancestors, innermost first, then the nearest heading.
  context: FingerprintContext[],
  // Present when the element is one of `count` structural copies, the `index`th from 0.
  // `text`: what this copy shows that the copies beside it do not (a card's title).
  repeat?: { index: number, count: number, distinct?: boolean, text?: string },
};

export type Collection = {
  // Each matches every copy, and nothing outside their parent.
  items: RankedSelector[],
  // Each matches exactly one element in every copy, relative to the copy.
  target: RankedSelector[],
};

export type PopupContainer = {
  // cookie: a root tagged with the attribute `window.__pwCookieBannerAttribute` names.
  // overlay: the outermost fixed-position ancestor, when no ancestor is a dialog.
  kind: 'cookie' | 'dialog' | 'alertdialog' | 'overlay',
  selectors: RankedSelector[],
  // It opened in answer to the user's action, as the page's script says
  // (`window.__pwPromptedElements`). False when nothing says so.
  prompted: boolean,
};

export type ClickAction = ActionWithSelector & {
  name: 'click',
  button: 'left' | 'middle' | 'right',
  modifiers: number,
  clickCount: number,
  position?: Point,
  // Normalized click point (each axis in [0,1]) relative to the recorded
  // element's padding box, so replay can reconstruct the exact pressed point
  // against the element's size at run time (robust to layout/viewport changes,
  // and to selector retargeting to an interactive ancestor).
  positionRatio?: Point,
};

export type HoverAction = ActionWithSelector & {
  name: 'hover',
  position?: Point,
  // Produced by the hover inference engine (recorded retroactively when a
  // committed action depended on content this hover revealed), as opposed to
  // a hover the user deliberately recorded.
  inferred?: boolean,
};

export type CheckAction = ActionWithSelector & {
  name: 'check',
};

export type UncheckAction = ActionWithSelector & {
  name: 'uncheck',
};

export type FillAction = ActionWithSelector & {
  name: 'fill',
  text: string,
  sensitive: boolean;
};

export type NavigateAction = ActionBase & {
  name: 'navigate',
  url: string,
};

export type OpenPageAction = ActionBase & {
  name: 'openPage',
  url: string,
};

export type ClosesPageAction = ActionBase & {
  name: 'closePage',
};

export type PressAction = ActionWithSelector & {
  name: 'press',
  key: string,
  modifiers: number,
};

export type SelectAction = ActionWithSelector & {
  name: 'select',
  options: string[],
  displayValue?: string,
};

export type SetInputFilesAction = ActionWithSelector & {
  name: 'setInputFiles',
  files: string[],
};

export type AssertTextAction = ActionWithSelector & {
  name: 'assertText',
  text: string,
  substring: boolean,
};

export type AssertValueAction = ActionWithSelector & {
  name: 'assertValue',
  value: string,
};

export type AssertCheckedAction = ActionWithSelector & {
  name: 'assertChecked',
  checked: boolean,
};

export type AssertVisibleAction = ActionWithSelector & {
  name: 'assertVisible',
};

export type AssertSnapshotAction = ActionWithSelector & {
  name: 'assertSnapshot',
  ariaSnapshot: string,
};

export type Action = ClickAction | HoverAction | CheckAction | ClosesPageAction | OpenPageAction | UncheckAction | FillAction | NavigateAction | PressAction | SelectAction | SetInputFilesAction | AssertTextAction | AssertValueAction | AssertCheckedAction | AssertVisibleAction | AssertSnapshotAction;
export type AssertAction = AssertCheckedAction | AssertValueAction | AssertTextAction | AssertVisibleAction | AssertSnapshotAction;
export type PerformOnRecordAction = ClickAction | HoverAction | CheckAction | UncheckAction | PressAction | SelectAction;

// Signals.

export type BaseSignal = {
};

export type NavigationSignal = BaseSignal & {
  name: 'navigation',
  url: string,
};

export type PopupSignal = BaseSignal & {
  name: 'popup',
  popupAlias: string,
};

export type DownloadSignal = BaseSignal & {
  name: 'download',
  downloadAlias: string,
};

export type DialogSignal = BaseSignal & {
  name: 'dialog',
  dialogAlias: string,
};

export type Signal = NavigationSignal | PopupSignal | DownloadSignal | DialogSignal;

export type FrameDescription = {
  pageGuid: string;
  pageAlias: string;
  framePath: string[];
  // One scored candidate set per iframe of the chain, outermost first (Qanary fork).
  frameSelectors?: RankedSelector[][];
};

export type ActionInContext = {
  frame: FrameDescription;
  description?: string;
  action: Action;
  startTime: number;
  endTime?: number;
};

export type SignalInContext = {
  frame: FrameDescription;
  signal: Signal;
  timestamp: number;
};
