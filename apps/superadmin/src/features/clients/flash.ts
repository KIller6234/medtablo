// One message that outlives the page it was made on (the card of a deleted client is gone).
let message = '';
export const setFlash = (text: string) => {
  message = text;
};
export const peekFlash = () => message;
export const clearFlash = () => {
  message = '';
};
