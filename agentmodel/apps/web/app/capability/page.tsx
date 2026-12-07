import type { Metadata } from "next";
import { Noto_Sans_SC } from "next/font/google";
import "./capability.css";

export const metadata: Metadata = {
  title: "AI建模智能体 · 产品能力图",
  description: "AI建模智能体产品能力图：擅长与不擅长的能力边界",
};

const noto = Noto_Sans_SC({
  subsets: ["latin"],
  weight: ["400", "500", "700"],
  display: "swap",
});

function TrophyIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M8 4h8v3a4 4 0 0 1-8 0V4Z"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <path
        d="M8 5H5.5A2.5 2.5 0 0 0 5.5 10c1.2 0 2.2-.6 2.5-1.5M16 5h2.5A2.5 2.5 0 0 1 18.5 10c-1.2 0-2.2-.6-2.5-1.5"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <path
        d="M12 11v3M9.5 20h5M12 14c2.2 0 3.5 1.2 3.5 3v1h-7v-1c0-1.8 1.3-3 3.5-3Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CubeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 3.5 20 8v8l-8 4.5L4 16V8l8-4.5Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path
        d="M12 12v8.5M12 12 20 8M12 12 4 8"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type CapCardProps = {
  title: string;
  images: { src: string; alt: string }[];
  variant?: "single" | "stack" | "weak";
};

function CapCard({ title, images, variant = "single" }: CapCardProps) {
  return (
    <article className={`cap-card cap-card--${variant}`}>
      <h3 className="cap-card-head">{title}</h3>
      <div className="cap-card-body">
        {images.map((img) => (
          <img key={img.src} src={img.src} alt={img.alt} loading="lazy" />
        ))}
      </div>
    </article>
  );
}

export default function CapabilityPage() {
  return (
    <main className={`cap-page ${noto.className}`}>
      <div className="cap-shell">
        <aside className="cap-title" aria-label="AI建模智能体产品能力图">
          <div className="cap-title-text">
            AI建模
            <br />
            智能体
            <br />
            产品能力图
          </div>
        </aside>

        <div className="cap-rails" aria-hidden="true">
          <div className="cap-rail-arrow" />
          <div className="cap-rail-arrow" />
        </div>

        <div className="cap-main">
          <section className="cap-section" aria-labelledby="cap-good">
            <div className="cap-section-label cap-section-label--good">
              <TrophyIcon />
              <div className="cap-divider" />
              <span id="cap-good">擅长</span>
            </div>
            <div className="cap-panel cap-panel--good">
              <div className="cap-row cap-row--equip">
                <CapCard
                  title="单体设备"
                  images={[
                    {
                      src: "/capability/equip-single.jpg",
                      alt: "单体设备示例：工业泵组",
                    },
                  ]}
                />
                <CapCard
                  title="小规模设备群"
                  images={[
                    {
                      src: "/capability/equip-group.jpg",
                      alt: "小规模设备群示例：变压器",
                    },
                  ]}
                />
                <CapCard
                  title="设备支持生成部分简易动画 (测试中)"
                  images={[
                    {
                      src: "/capability/equip-anim.jpg",
                      alt: "设备简易动画示例：三维变压器",
                    },
                  ]}
                />
              </div>
              <div className="cap-row cap-row--arch">
                <CapCard
                  title="单体建筑"
                  variant="stack"
                  images={[
                    {
                      src: "/capability/arch-single-photo.jpg",
                      alt: "单体建筑实景",
                    },
                    {
                      src: "/capability/arch-single-model.jpg",
                      alt: "单体建筑三维模型",
                    },
                  ]}
                />
                <CapCard
                  title="小规模建筑群"
                  variant="stack"
                  images={[
                    {
                      src: "/capability/arch-group-photo.jpg",
                      alt: "小规模建筑群实景",
                    },
                    {
                      src: "/capability/arch-group-model.jpg",
                      alt: "小规模建筑群三维模型",
                    },
                  ]}
                />
              </div>
            </div>
          </section>

          <section className="cap-section" aria-labelledby="cap-weak">
            <div className="cap-section-label cap-section-label--weak">
              <CubeIcon />
              <div className="cap-divider" />
              <span id="cap-weak">不擅长</span>
            </div>
            <div className="cap-panel">
              <div className="cap-row cap-row--weak">
                <CapCard
                  title="大建筑群"
                  variant="weak"
                  images={[
                    {
                      src: "/capability/weak-arch.jpg",
                      alt: "大建筑群示例",
                    },
                  ]}
                />
                <CapCard
                  title="大设备群 (产线)"
                  variant="weak"
                  images={[
                    {
                      src: "/capability/weak-equip.jpg",
                      alt: "大设备群产线示例",
                    },
                  ]}
                />
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
