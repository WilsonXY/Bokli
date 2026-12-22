import fs from "node:fs";
import { renderToString } from "react-dom/server";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { pages, routes } from "@/routes";

const html = fs.readFileSync("out/index.html", "utf8");
for (const address of Object.keys(pages)) {
  const page = renderToString(<RouterProvider router={createMemoryRouter(routes, { initialEntries: [address] })} />);
  fs.writeFileSync(`out${address === "/" ? "/index" : address}.html`, html.replace("<!--page-->", () => page));
}
