import { defineConfig } from "vitepress";
import { withMermaid } from "vitepress-plugin-mermaid";

export default withMermaid(
  defineConfig({
    title: "Poke Computer",
    description: "Windows MCP control bridge for Poke",
    head: [["link", { rel: "icon", href: "/logo-light.png" }]],
    themeConfig: {
      logo: {
        light: "/logo-light.png",
        dark: "/logo-dark.png",
        alt: "Poke Computer",
      },
      nav: [
        { text: "Guide", link: "/getting-started" },
        { text: "Tools", link: "/tools" },
        { text: "Agents", link: "/agents/" },
        { text: "CLI", link: "/cli" },
      ],
      sidebar: [
        {
          text: "Guide",
          items: [
            { text: "Getting Started", link: "/getting-started" },
            { text: "How It Works", link: "/how-it-works" },
            { text: "Tools", link: "/tools" },
            { text: "Security", link: "/security" },
          ],
        },
        {
          text: "Agents",
          items: [
            { text: "Overview", link: "/agents/" },
            { text: "Creating Agents", link: "/agents/creating" },
            { text: "Installing Agents", link: "/agents/installing" },
            { text: "Community Agents", link: "/agents/community" },
            { text: "Sharing Agents", link: "/agents/sharing" },
          ],
        },
        {
          text: "Reference",
          items: [{ text: "CLI Reference", link: "/cli" }],
        },
      ],
      socialLinks: [
        { icon: "github", link: "https://github.com/canbolayir/poke-computer" },
        { icon: "npm", link: "https://www.npmjs.com/package/poke-computer" },
      ],
      footer: {
        message: "Windows control bridge for Poke over MCP.",
        copyright: "Released under the MIT License.",
      },
      editLink: {
        pattern: "https://github.com/canbolayir/poke-computer/edit/main/docs/:path",
        text: "Edit this page on GitHub",
      },
    },
    mermaid: {
      theme: "neutral",
      themeVariables: {
        fontSize: "13px",
      },
    },
  }),
);
