import { motion } from "framer-motion";

export default function Watermark({
  bottom = 24,
  className = "",
}: {
  bottom?: number;
  className?: string;
}) {
  return (
    <motion.div
      aria-hidden="true"
      initial={{ opacity: 0, x: 60 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.9, delay: 1.1, ease: "easeOut" }}
      style={{
        position: "fixed",
        right: "1.25rem",
        bottom: `${bottom * 0.25}rem`,
        zIndex: 60,
      }}
      className={`pointer-events-none select-none ${className}`}
    >
      {/* Floating body */}
      <motion.div
        animate={{ y: [0, -10, 0] }}
        transition={{ duration: 4, repeat: Infinity, ease: "easeInOut" }}
        className="relative flex items-center gap-2.5 rounded-full border border-pink-500/30 bg-black/60 px-4 py-2 backdrop-blur-md shadow-[0_0_24px_rgba(236,72,153,0.25),inset_0_1px_0_rgba(255,255,255,0.06)]"
      >
        {/* Soft outer glow pulse */}
        <motion.span
          animate={{ opacity: [0.35, 0.7, 0.35], scale: [1, 1.15, 1] }}
          transition={{ duration: 3, repeat: Infinity, ease: "easeInOut" }}
          className="absolute inset-0 rounded-full bg-pink-600/10 blur-md"
        />

        {/* Live pulse dot */}
        <span className="relative flex h-2 w-2 shrink-0">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-pink-400 opacity-75" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-gradient-to-br from-pink-400 to-pink-600 shadow-[0_0_8px_rgba(236,72,153,0.9)]" />
        </span>

        {/* Gradient name */}
        <span className="relative text-[9px] md:text-[10px] font-black uppercase tracking-[0.28em] text-transparent bg-clip-text bg-gradient-to-r from-pink-300 via-white to-pink-400 [filter:drop-shadow(0_0_6px_rgba(236,72,153,0.45))]">
          Dharshan Vishnupriya
        </span>
      </motion.div>
    </motion.div>
  );
}
