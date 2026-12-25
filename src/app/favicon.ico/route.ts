import Icon from "@/app/icon";

export const runtime = "edge";

export function GET() {
  const response = Icon();
  response.headers.set("Cache-Control", "public, max-age=86400");
  return response;
}
