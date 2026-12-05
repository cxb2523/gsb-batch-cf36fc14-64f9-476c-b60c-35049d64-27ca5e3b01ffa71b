"use client";
import { useState } from "react";
import { NeutralToneMapping } from "three";
import { Canvas } from "@react-three/fiber";
import { useGLTF, Environment, Lightformer } from "@react-three/drei";
import { Physics } from "@react-three/rapier";
import Band, { BadgeArt } from "@/components/band";

useGLTF.preload("/assets/3d/card.glb");

if (typeof window !== "undefined") {
  const originalWarn = console.warn;
  console.warn = (...args: any[]) => {
    const msg = args[0];
    if (typeof msg === "string") {
      if (
        msg.includes("THREE.Clock") ||
        msg.includes("deprecated parameters") ||
        msg.includes("THREE.WebGLProgram")
      ) {
        return;
      }
    }
    originalWarn(...args);
  };
}

/**
 * The badge can be shown with any number of looks. Switching swaps every input `Band` draws
 * from, so the card and the lanyard are recomposed for the new person instead of keeping the
 * previous artwork's pixels.
 */
const BADGES = [
  {
    id: "daffa",
    label: "Daffa",
    art: {
      name: "Daffa Haidar N. Z.",
      role: "Senior Software Engineer",
      title: "Software Engineer",
      backText: "Core Team",
      photo: "/assets/images/daffa.png",
      logo: "/assets/images/company-logo.png",
      cardBackground: "/assets/images/card-texture.avif",
      lanyardFabric: "/assets/images/lanyard-texture.jpg",
    },
  },
  {
    id: "orbit",
    label: "Orbit Labs",
    art: {
      name: "Lina Prameswari",
      role: "Product Designer",
      title: "Design Lead",
      backText: "Orbit Labs",
      photo: "/assets/images/alt-photo.svg",
      logo: "/assets/images/alt-company-logo.svg",
      cardBackground: "/assets/images/alt-card-texture.svg",
      lanyardFabric: "/assets/images/alt-lanyard-texture.svg",
    },
  },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  art: BadgeArt;
}>;

export default function Register() {
  const [selected, setSelected] = useState(0);
  const badge = BADGES[selected];

  return (
    <div className="relative h-screen w-full bg-white">
      <div className="flex h-screen w-full ">
        <Canvas
          camera={{ position: [0, 0, 13], fov: 25 }}
          // keeps texture colors true; the default ACES washed out the card photo
          gl={{ toneMapping: NeutralToneMapping }}
          // touch-action: none, or mobile browsers take a finger drag as a scroll/pull-to-refresh
          // and cancel the pointer, so the card can't be dragged by touch
          style={{ backgroundColor: "transparent", touchAction: "none" }}
        >
          <ambientLight intensity={Math.PI} />
          <Physics
            debug={false}
            interpolate
            gravity={[0, -40, 0]}
            timeStep={1 / 60}
          >
            <Band {...badge.art} />
          </Physics>
          <Environment blur={0.75}>
            <Lightformer
              intensity={2}
              color="white"
              position={[0, -1, 5]}
              rotation={[0, 0, Math.PI / 3]}
              scale={[100, 0.1, 1]}
            />
            <Lightformer
              intensity={3}
              color="white"
              position={[-1, -1, 1]}
              rotation={[0, 0, Math.PI / 3]}
              scale={[100, 0.1, 1]}
            />
            <Lightformer
              intensity={3}
              color="white"
              position={[1, 1, 1]}
              rotation={[0, 0, Math.PI / 3]}
              scale={[100, 0.1, 1]}
            />
            <Lightformer
              intensity={10}
              color="white"
              position={[-10, 0, 14]}
              rotation={[0, Math.PI / 2, Math.PI / 3]}
              scale={[100, 10, 1]}
            />
          </Environment>
        </Canvas>
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-6 flex justify-center">
        <div className="pointer-events-auto flex gap-2 rounded-full border border-black/10 bg-white/80 p-1.5 shadow-lg backdrop-blur">
          {BADGES.map((option, index) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setSelected(index)}
              aria-pressed={index === selected}
              className={`rounded-full px-4 py-2 text-sm font-medium transition-colors ${
                index === selected
                  ? "bg-black text-white"
                  : "text-black hover:bg-black/10"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
