import { PackageBuyView } from "../../../../../../components/customer/PackageBuyView";

export default async function GroceryPackageBuyPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <PackageBuyView packageId={id} />;
}
