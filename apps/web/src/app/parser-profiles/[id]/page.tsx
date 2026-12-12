import { ParserProfileDetailView } from "@/components/parser-profiles/parser-profile-detail-view";

export const dynamic = "force-dynamic";

export default async function ParserProfileDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <ParserProfileDetailView
      backHref="/parser-profiles"
      backLabelKey="i18n.parserProfiles.back"
      id={id}
    />
  );
}
