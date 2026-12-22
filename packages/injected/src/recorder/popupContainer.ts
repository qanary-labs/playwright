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

import type * as actions from '@recorder/actions';

type PopupWindow = Window & {
  // Set by the page's own script, both optional: the attribute it tags cookie/consent banner
  // roots with, and the elements that opened in answer to the user's action.
  __pwCookieBannerAttribute?: string,
  __pwPromptedElements?: WeakSet<Element>,
};

// The popup an element sits in: its nearest cookie banner root, otherwise its nearest dialog (a
// banner's own dialog is the banner), otherwise its outermost fixed-position ancestor, open shadow
// roots crossed. `prompted` when that popup, or anything
// between it and the page, opened in answer to the user's own action.
export function popupAround(element: Element): { element: Element, kind: actions.PopupContainer['kind'], prompted: boolean } | undefined {
  const window = element.ownerDocument.defaultView as PopupWindow | null;
  if (!window)
    return;
  const attribute = window.__pwCookieBannerAttribute;
  const opened = window.__pwPromptedElements;
  let popup: { element: Element, kind: actions.PopupContainer['kind'] } | undefined;
  let outermost: Element | undefined;
  let prompted = false;
  for (let e: Element | undefined = element; e; e = parentOrShadowHost(e)) {
    if (e === e.ownerDocument.documentElement || e === e.ownerDocument.body)
      break;
    if (opened?.has(e))
      prompted = true;
    const kind = popupKind(e, attribute);
    if (kind && (!popup || (kind === 'cookie' && popup.kind !== 'cookie')))
      popup = { element: e, kind };
    if (window.getComputedStyle(e).position === 'fixed')
      outermost = e;
  }
  if (!popup && outermost)
    popup = { element: outermost, kind: 'overlay' };
  return popup && { ...popup, prompted };
}

function parentOrShadowHost(element: Element): Element | undefined {
  return element.parentElement ?? (element.getRootNode() as Partial<ShadowRoot>).host;
}

function popupKind(element: Element, cookieBannerAttribute: string | undefined): actions.PopupContainer['kind'] | undefined {
  if (cookieBannerAttribute && element.hasAttribute(cookieBannerAttribute))
    return 'cookie';
  if (element.matches('[role=alertdialog]'))
    return 'alertdialog';
  if (element.matches('[role=dialog], [aria-modal=true], dialog'))
    return 'dialog';
}
