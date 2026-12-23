import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Game } from "@/components/game/Game";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Bible Trivia Run" },
      { name: "description", content: "How many Bible questions can you answer? A Bible trivia runner in 12 languages." },
      { property: "og:title", content: "Bible Trivia Run" },
      { property: "og:description", content: "How many Bible questions can you answer? A Bible trivia runner in 12 languages." },
    ],
  }),
  component: Index,
});

function Index() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return <div className="h-[100svh] w-screen bg-black" />;
  return <Game />;
}
