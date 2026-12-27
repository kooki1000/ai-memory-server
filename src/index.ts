export default {
  fetch() {
    return new Response("AI Memory Server");
  },
} satisfies ExportedHandler<Env>;
