import { SessionReader } from '@/components/reader/continuation/reader';

export default async function Page({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  return <SessionReader key={sessionId} sessionId={sessionId} mode="story" />;
}
