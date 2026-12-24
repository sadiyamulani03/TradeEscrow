import "@testing-library/jest-dom";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// Unmount every rendered component after each test so the DOM does not
// accumulate across tests (getByRole/getByText would otherwise match leftovers).
afterEach(() => cleanup());
