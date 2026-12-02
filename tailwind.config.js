/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/**/*.{js,jsx,ts,tsx}",],
  theme: {
    extend: {
      colors: {
        navy: { DEFAULT: '#0a192f', light: '#112240' },
        light: '#ccd6f6',
        slate: '#8892b0',
        accent: '#db2777',
        ink: { DEFAULT: '#1f2430', soft: '#4b5263', faint: '#9aa1b1' },
        paper: '#f6f7fb',
      },
      keyframes: {
        nudge: {
          '0%, 100%': { transform: 'translate(-50%, 0)' },
          '50%': { transform: 'translate(-50%, 8px)' },
        },
      },
      animation: {
        nudge: 'nudge 2s ease-in-out infinite',
      },
    },
  },
  plugins: [],
}
