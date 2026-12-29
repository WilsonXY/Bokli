import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";

export function renderInRouter(element: ReactElement) {
  const router = createMemoryRouter([{ path: "*", element }]);
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

export const bareText = (html: string) => html.replace(/<[^>]*>|\s/g, "");

export const amountAfter = (html: string, label: string) =>
  bareText(html).match(new RegExp(`${bareText(label)}(\u2212?RM[\\d,]+\\.\\d\\d)`))?.[1];
