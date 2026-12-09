"use client";

import { useEffect, useRef } from "react";
import { useAnimation } from "@/contexts/animation-context";

interface Particle {
    x: number; y: number;
    vx: number; vy: number;
    radius: number;
}

const COUNT = 350;
const CONNECT_DIST = 120;
const MOUSE_RADIUS = 180;

export function AuthCanvas() {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const particlesRef = useRef<Particle[]>([]);
    const animIdRef = useRef<number>(0);
    const mouseRef = useRef({ x: -2000, y: -2000 });
    const avoidRectRef = useRef<DOMRect | null>(null);
    const { animationsEnabled } = useAnimation();

    useEffect(() => {
        if (typeof window === "undefined") return;
        const canvas = canvasRef.current;
        if (!canvas) return;

        canvas.width  = window.innerWidth;
        canvas.height = window.innerHeight;

        const updateAvoidRect = () => {
            const el = document.getElementById("auth-content");
            if (el) avoidRectRef.current = el.getBoundingClientRect();
        };
        updateAvoidRect();
        setTimeout(updateAvoidRect, 300);

        const spawnParticle = (): Particle => {
            const rect = avoidRectRef.current;
            const pad = 50;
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
            return {
                x, y,
                vx: (Math.random() - 0.5) * 0.9,
                vy: (Math.random() - 0.5) * 0.9,
                radius: Math.random() * 1.8 + 0.8,
            };
        };

        particlesRef.current = Array.from({ length: COUNT }, spawnParticle);

        const handleResize = () => {
            canvas.width  = window.innerWidth;
            canvas.height = window.innerHeight;
            updateAvoidRect();
        };
        window.addEventListener("resize", handleResize);
        return () => window.removeEventListener("resize", handleResize);
    }, []);

    useEffect(() => {
        if (typeof window === "undefined") return;
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const mouse = mouseRef.current;

        const renderFrame = (animate: boolean) => {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            const particles = particlesRef.current;

            if (animate) {
                for (const p of particles) {
                    const mdx = mouse.x - p.x;
                    const mdy = mouse.y - p.y;
                    const mdist = Math.sqrt(mdx * mdx + mdy * mdy);
                    if (mdist < MOUSE_RADIUS && mdist > 0) {
                        const force = ((MOUSE_RADIUS - mdist) / MOUSE_RADIUS) * 0.5;
                        p.vx -= (mdx / mdist) * force;
                        p.vy -= (mdy / mdist) * force;
                    }
                    const rect = avoidRectRef.current;
                    if (rect) {
                        const pad = 50;
                        const inZone =
                            p.x > rect.left - pad && p.x < rect.right + pad &&
                            p.y > rect.top - pad && p.y < rect.bottom + pad;
                        if (inZone) {
                            const nx = Math.max(rect.left, Math.min(rect.right, p.x));
                            const ny = Math.max(rect.top,  Math.min(rect.bottom, p.y));
                            const ex = p.x - nx;
                            const ey = p.y - ny;
                            const ed = Math.sqrt(ex * ex + ey * ey);
                            if (ed > 0 && ed < pad) {
                                const force = (pad - ed) / pad * 0.5;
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
                    if (speed > 1.6) { p.vx = (p.vx / speed) * 1.6; p.vy = (p.vy / speed) * 1.6; }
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
                        const alpha = (1 - dist / CONNECT_DIST) * 0.28;
                        ctx.strokeStyle = `rgba(165,180,252,${alpha})`;
                        ctx.lineWidth = 1;
                        ctx.beginPath();
                        ctx.moveTo(particles[i].x, particles[i].y);
                        ctx.lineTo(particles[j].x, particles[j].y);
                        ctx.stroke();
                    }
                }
            }

            for (const p of particles) {
                ctx.fillStyle = `rgba(165,180,252,0.55)`;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
                ctx.fill();
            }
        };

        const draw = () => {
            renderFrame(true);
            animIdRef.current = requestAnimationFrame(draw);
        };

        if (!animationsEnabled) {
            cancelAnimationFrame(animIdRef.current);
            renderFrame(false);
            return;
        }

        const onMouseMove = (e: MouseEvent) => { mouse.x = e.clientX; mouse.y = e.clientY; };
        const onMouseLeave = () => { mouse.x = -2000; mouse.y = -2000; };
        const onVisibility = () => {
            if (document.hidden) cancelAnimationFrame(animIdRef.current);
            else draw();
        };

        draw();
        window.addEventListener("mousemove", onMouseMove);
        window.addEventListener("mouseleave", onMouseLeave);
        document.addEventListener("visibilitychange", onVisibility);

        return () => {
            cancelAnimationFrame(animIdRef.current);
            window.removeEventListener("mousemove", onMouseMove);
            window.removeEventListener("mouseleave", onMouseLeave);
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
