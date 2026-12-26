import { Footer } from "@/components/footer";

export default function BelowSignIn() {
    return (
        // Over the lower edge of the wall.
        <div className="relative z-10">
            <Footer onWall />
        </div>
    );
}
