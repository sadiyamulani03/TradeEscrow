import { redirect } from "next/navigation";

/** Backwards-compatible redirect to the single deal creation route. */
export default function LegacyNewDealRoute() {
  redirect("/deals/new");
}
