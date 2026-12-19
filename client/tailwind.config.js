/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        primary: "var(--primary-color, #E11D48)",
        secondary: "var(--secondary-color, #4F46E5)",
        accent: "var(--accent-color, #F59E0B)",
      },
    },
  },
  plugins: [],
};
