import { redirect } from "next/navigation";

/** Preserve old shared links while using the canonical deal URL. */
export default async function LegacyAssignedDealRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/deals/assigned/${id}`);
}
