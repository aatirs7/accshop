import { serverMetadata } from "@/lib/connector/urls";

export const dynamic = "force-dynamic";
export const GET = () => serverMetadata();
