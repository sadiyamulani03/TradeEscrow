import { redirect } from "next/navigation";

/** Keep one canonical deal-creation entry point. */
export default function NewDealRedirect() {
  redirect("/deals/new-v2");
}
