// Kept tiny on purpose: the page may load this file with a cache-busting query string, and no other
// chunk may import it back, or the scene's modules would be instantiated twice.
import('./main.js');
