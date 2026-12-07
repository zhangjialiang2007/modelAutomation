import { Suspense } from "react";
import { ProjectsPage } from "./components/ProjectsPage";

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div style={{ padding: 28, color: "var(--muted)" }}>加载项目…</div>
      }
    >
      <ProjectsPage />
    </Suspense>
  );
}
