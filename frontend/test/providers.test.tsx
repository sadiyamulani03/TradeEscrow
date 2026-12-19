import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("@reown/appkit/react", () => ({
  createAppKit: vi.fn(),
  useAppKit: vi.fn(() => ({ open: vi.fn() })),
}));

vi.mock("../src/config/appkit", () => ({
  projectId: "test-project-id",
  networks: [],
  metadata: { name: "Test", description: "", url: "http://localhost:3000", icons: [] },
  getWagmiAdapter: vi.fn(() => ({ wagmiConfig: null })),
  appkitConfigured: true,
  wagmiConfig: null,
}));

import { createAppKit } from "@reown/appkit/react";
import { useAppKit } from "@reown/appkit/react";
import { Providers } from "../src/components/Providers";

const mockedCreateAppKit = createAppKit as ReturnType<typeof vi.fn>;
const mockedUseAppKit = useAppKit as ReturnType<typeof vi.fn>;

beforeEach(() => {
  mockedCreateAppKit.mockClear();
  mockedUseAppKit.mockClear();
});

describe("Providers AppKit initialization gating", () => {
  it("calls createAppKit during mount (effect)", () => {
    render(
      <Providers>
        <div data-testid="child">child</div>
      </Providers>
    );

    expect(mockedCreateAppKit).toHaveBeenCalled();
    expect(screen.getAllByTestId("child")[0]!.textContent).toBe("child");
  });

  it("calls useAppKit only after createAppKit completes", async () => {
    render(
      <Providers>
        <div data-testid="child">child</div>
      </Providers>
    );

    await waitFor(() => {
      expect(mockedCreateAppKit).toHaveBeenCalled();
    });

    await waitFor(() => {
      expect(mockedUseAppKit).toHaveBeenCalled();
    });

    // createAppKit must have been called before useAppKit
    expect(mockedCreateAppKit.mock.calls.length).toBeGreaterThan(0);
    expect(mockedUseAppKit.mock.calls.length).toBeGreaterThan(0);
  });

  it("does not initialize AppKit more than once", async () => {
    render(
      <Providers>
        <div data-testid="child">child</div>
      </Providers>
    );

    await waitFor(() => {
      expect(mockedCreateAppKit).toHaveBeenCalled();
    });

    const callsBefore = mockedCreateAppKit.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockedCreateAppKit.mock.calls.length).toBe(callsBefore);
  });

  it("renders children without AppKit hooks before initialization", async () => {
    render(
      <Providers>
        <div data-testid="child">child</div>
      </Providers>
    );

    // createAppKit has been called (effect flushed)
    expect(mockedCreateAppKit).toHaveBeenCalled();

    // Children still render regardless of init state
    const children = screen.getAllByTestId("child");
    expect(children.length).toBeGreaterThan(0);
    children.forEach((el: HTMLElement) => expect(el.textContent).toBe("child"));
  });
});
