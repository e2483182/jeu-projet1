import { type RouteConfig, index, route } from '@react-router/dev/routes';

export default [
  index('routes/accueil.tsx'),
  route('partie/:id', 'routes/partie.tsx'),
  route('historique', 'routes/historique.tsx'),
] satisfies RouteConfig;
