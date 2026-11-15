import ComparativaView from "./ComparativaView";

export default async function AnalizadorCompetidoresPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ComparativaView projectId={id} />;
}
