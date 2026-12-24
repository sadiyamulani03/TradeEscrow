import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@reown/appkit/react", () => ({
  createAppKit: vi.fn(),
  useAppKit: vi.fn(() => ({ open: vi.fn() })),
}));

vi.mock("../src/config/appkit", () => ({
  projectId: null,
  networks: [],
  metadata: { name: "TradeEscrow", description: "", url: "http://localhost:3000", icons: [] },
  getWagmiAdapter: vi.fn(() => null),
  appkitConfigured: false,
  wagmiConfig: null,
}));

import { Providers } from "../src/components/Providers";

describe("Providers without a Reown project ID", () => {
  it("renders the application through the fallback wallet configuration", () => {
    render(
      <Providers>
        <div data-testid="application-content">TradeEscrow application</div>
      </Providers>,
    );

    expect(screen.getByTestId("application-content").textContent).toBe("TradeEscrow application");
    expect(screen.queryByText("TradeEscrow is not configured")).toBeNull();
  });
});
