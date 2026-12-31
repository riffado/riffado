/**
 * @vitest-environment jsdom
 *
 * The slider's thumb was recreated on every change, so it lost focus and
 * the arrow keys moved it by one step only.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { Slider } from "@/components/ui/slider";

function Volume() {
    const [value, setValue] = useState([75]);
    return <Slider value={value} onValueChange={setValue} />;
}

afterEach(cleanup);

it("keeps focus while the arrow keys move the slider", () => {
    global.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
    render(<Volume />);
    screen.getByRole("slider").focus();
    for (let i = 0; i < 3; i++) {
        fireEvent.keyDown(document.activeElement as Element, {
            key: "ArrowRight",
        });
    }
    const slider = screen.getByRole("slider");
    expect(slider.getAttribute("aria-valuenow")).toBe("78");
    expect(document.activeElement).toBe(slider);
});
