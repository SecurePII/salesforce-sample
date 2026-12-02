jest.mock(
    'lightning/platformShowToastEvent',
    () => ({
        ShowToastEvent: jest.fn().mockImplementation(
            (opts) =>
                new CustomEvent('lightning__showtoast', {
                    bubbles: true,
                    composed: true,
                    detail: opts
                })
        )
    }),
    { virtual: true }
);
