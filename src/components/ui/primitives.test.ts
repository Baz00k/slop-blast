import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Input } from "./input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";

describe("owned social UI primitives", () => {
  it("keeps native input semantics and shared focus, sizing, and disabled styles", () => {
    const markup = renderToStaticMarkup(
      createElement(Input, {
        name: "username",
        required: true,
        disabled: true,
        "aria-describedby": "username-help",
        className: "bg-secondary",
      }),
    );
    expect(markup).toContain('data-slot="input"');
    expect(markup).toContain('type="text"');
    expect(markup).toContain('name="username"');
    expect(markup).toContain('aria-describedby="username-help"');
    expect(markup).toContain("disabled");
    expect(markup).toContain("min-h-11");
    expect(markup).toContain("text-base");
    expect(markup).toContain("bg-secondary");
    expect(markup).not.toContain("bg-card");
    expect(markup).toContain("focus-visible:outline-ring");
  });

  it("links each tab to its panel and renders only the selected content", () => {
    const markup = renderToStaticMarkup(
      createElement(
        Tabs,
        { defaultValue: "daily" },
        createElement(
          TabsList,
          { "aria-label": "Game mode" },
          createElement(TabsTrigger, { value: "classic" }, "Classic"),
          createElement(TabsTrigger, { value: "daily" }, "Daily"),
        ),
        createElement(TabsContent, { value: "classic" }, "Classic results"),
        createElement(TabsContent, { value: "daily" }, "Daily results"),
      ),
    );
    expect(markup).toContain('role="tablist"');
    expect(markup).toMatch(/aria-selected="false"[^>]*>Classic/);
    expect(markup).toMatch(/aria-selected="true"[^>]*>Daily/);
    expect(markup).toContain("Daily results");
    expect(markup).not.toContain("Classic results");
    const daily = markup.match(/<button[^>]*aria-selected="true"[^>]*>/)![0];
    const controls = daily.match(/aria-controls="([^"]+)"/)![1];
    expect(markup).toContain(`id="${controls}"`);
  });
});
