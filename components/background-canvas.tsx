"use client";

import { useEffect, useRef } from "react";
import { useAnimation } from "@/contexts/animation-context";

interface Particle {
    x: number; y: number;
    vx: number; vy: number;
    radius: number;
}

const COUNT = 300;
const CONNECT_DIST = 120;
const MOUSE_RADIUS = 200;

export function BackgroundCanvas() {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const particlesRef = useRef<Particle[]>([]);
    const animIdRef = useRef<number>(0);
    const mouseRef = useRef({ x: -2000, y: -2000 });
    const heroRectRef = useRef<DOMRect | null>(null);
    const { animationsEnabled } = useAnimation();

    useEffect(() => {
        if (typeof window === "undefined") return;
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const updateHeroRect = () => {
            const el = document.getElementById("hero-content");
            if (el) heroRectRef.current = el.getBoundingClientRect();
        };

        // Initialize canvas size and particles on first run only
        if (particlesRef.current.length === 0) {
            canvas.width  = window.innerWidth;
            canvas.height = window.innerHeight;
            updateHeroRect();

            const spawnParticle = (): Particle => {
                const rect = heroRectRef.current;
                const pad = 40;
                let x: number, y: number;
                let tries = 0;
                do {
                    x = Math.random() * canvas.width;
                    y = Math.random() * canvas.height;
                    tries++;
                } while (
                    rect && tries < 30 &&
                    x > rect.left - pad && x < rect.right + pad &&
                    y > rect.top - pad && y < rect.bottom + pad
                );
                return { x, y, vx: (Math.random() - 0.5) * 1.0, vy: (Math.random() - 0.5) * 1.0, radius: Math.random() * 2 + 1 };
            };

            particlesRef.current = Array.from({ length: COUNT }, spawnParticle);
        }

        const isDark = () => document.documentElement.classList.contains("dark");
        const mouse = mouseRef.current;

        const renderFrame = (animate: boolean) => {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            const dark = isDark();
            const particles = particlesRef.current;

            if (animate) {
                for (const p of particles) {
                    const dx = mouse.x - p.x;
                    const dy = mouse.y - p.y;
                    const dist = Math.sqrt(dx * dx + dy * dy);
                    if (dist < MOUSE_RADIUS && dist > 0) {
                        const force = ((MOUSE_RADIUS - dist) / MOUSE_RADIUS) * 0.5;
                        p.vx -= (dx / dist) * force;
                        p.vy -= (dy / dist) * force;
                    }
                    const rect = heroRectRef.current;
                    if (rect) {
                        const pad = 40;
                        const inZone =
                            p.x > rect.left - pad && p.x < rect.right + pad &&
                            p.y > rect.top - pad && p.y < rect.bottom + pad;
                        if (inZone) {
                            const nx = Math.max(rect.left, Math.min(rect.right, p.x));
                            const ny = Math.max(rect.top, Math.min(rect.bottom, p.y));
                            const ex = p.x - nx;
                            const ey = p.y - ny;
                            const ed = Math.sqrt(ex * ex + ey * ey);
                            if (ed > 0 && ed < pad) {
                                const force = (pad - ed) / pad * 0.45;
                                p.vx += (ex / ed) * force;
                                p.vy += (ey / ed) * force;
                            } else if (ed === 0) {
                                p.vx += (Math.random() - 0.5) * 1;
                                p.vy += (Math.random() - 0.5) * 1;
                            }
                        }
                    }
                    p.vx += (Math.random() - 0.5) * 0.04;
                    p.vy += (Math.random() - 0.5) * 0.04;
                    const speed = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
                    if (speed > 1.8) { p.vx = (p.vx / speed) * 1.8; p.vy = (p.vy / speed) * 1.8; }
                    p.vx *= 0.992;
                    p.vy *= 0.992;
                    p.x += p.vx;
                    p.y += p.vy;
                    if (p.x < 0) p.x = canvas.width;
                    if (p.x > canvas.width) p.x = 0;
                    if (p.y < 0) p.y = canvas.height;
                    if (p.y > canvas.height) p.y = 0;
                }
            }

            for (let i = 0; i < particles.length; i++) {
                for (let j = i + 1; j < particles.length; j++) {
                    const dx = particles[i].x - particles[j].x;
                    const dy = particles[i].y - particles[j].y;
                    const dist = Math.sqrt(dx * dx + dy * dy);
                    if (dist < CONNECT_DIST) {
                        const alpha = (1 - dist / CONNECT_DIST) * (dark ? 0.28 : 0.3);
                        ctx.strokeStyle = dark ? `rgba(165,180,252,${alpha})` : `rgba(99,102,241,${alpha})`;
                        ctx.lineWidth = 1;
                        ctx.beginPath();
                        ctx.moveTo(particles[i].x, particles[i].y);
                        ctx.lineTo(particles[j].x, particles[j].y);
                        ctx.stroke();
                    }
                }
            }

            for (const p of particles) {
                ctx.fillStyle = dark ? `rgba(165,180,252,0.55)` : `rgba(99,102,241,0.7)`;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
                ctx.fill();
            }
        };

        if (!animationsEnabled) {
            cancelAnimationFrame(animIdRef.current);
            renderFrame(false);

            const handleResize = () => {
                canvas.width  = window.innerWidth;
                canvas.height = window.innerHeight;
                updateHeroRect();
                renderFrame(false);
            };
            window.addEventListener("resize", handleResize);
            return () => window.removeEventListener("resize", handleResize);
        }

        const onMouseMove = (e: MouseEvent) => { mouse.x = e.clientX; mouse.y = e.clientY; };
        const onMouseLeave = () => { mouse.x = -2000; mouse.y = -2000; };
        const onVisibility = () => {
            if (document.hidden) cancelAnimationFrame(animIdRef.current);
            else draw();
        };
        const handleResize = () => {
            canvas.width  = window.innerWidth;
            canvas.height = window.innerHeight;
            updateHeroRect();
        };

        const draw = () => {
            renderFrame(true);
            animIdRef.current = requestAnimationFrame(draw);
        };

        draw();
        window.addEventListener("mousemove", onMouseMove);
        window.addEventListener("mouseleave", onMouseLeave);
        window.addEventListener("resize", handleResize);
        document.addEventListener("visibilitychange", onVisibility);

        return () => {
            cancelAnimationFrame(animIdRef.current);
            window.removeEventListener("mousemove", onMouseMove);
            window.removeEventListener("mouseleave", onMouseLeave);
            window.removeEventListener("resize", handleResize);
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, [animationsEnabled]);

    return (
        <canvas
            ref={canvasRef}
            aria-hidden="true"
            className="fixed inset-0 pointer-events-none z-[1]"
            style={{ display: "block" }}
        />
    );
}
