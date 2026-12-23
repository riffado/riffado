/**
 * @vitest-environment jsdom
 *
 * Sliders put their label on the wrapper, not on the thumb that takes focus,
 * so screen readers announced them without a name.
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { NightSlider } from "@/components/recording/night-slider";
import { Slider } from "@/components/ui/slider";

beforeEach(() => {
    global.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
});
afterEach(cleanup);

it("names the slider that takes focus", () => {
    render(
        <>
            <Slider value={[75]} aria-label="Volume" />
            <NightSlider value={[10]} aria-label="Seek" />
        </>,
    );
    expect(screen.getByRole("slider", { name: "Volume" }).tabIndex).toBe(0);
    expect(screen.getByRole("slider", { name: "Seek" }).tabIndex).toBe(0);
});
