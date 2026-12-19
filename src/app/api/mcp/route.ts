import { handleMcpRequest } from "@/lib/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function GET(req: Request) {
  return handleMcpRequest(req);
}

export function POST(req: Request) {
  return handleMcpRequest(req);
}

export function DELETE(req: Request) {
  return handleMcpRequest(req);
}

export function OPTIONS(req: Request) {
  return handleMcpRequest(req);
}
