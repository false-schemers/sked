;; comments
#;(foo
  bar . baz)
#;datum
#;3456.14
#|
  These comments may be #| nested |# like this one
|#
#;(define-syntax letrec)
(define-syntax letrec
  (er-macro-transformer
   (lambda (expr rename compare)
     ((lambda (defs)
        `(,(rename 'lambda) () ,@defs ,@(cddr expr)))
      (map (lambda (x) (cons (rename 'define) x)) (cadr expr))))))

(define-syntax let
  (er-macro-transformer
   (lambda (expr rename compare)
     (if (null? (cdr expr)) (error "empty let" expr))
     (if (null? (cddr expr)) (error "no let body" expr))
     ((lambda (bindings)
        (if (list? bindings) #f (error "bad let bindings")))
      (if (every (lambda (x)
                   (if (pair? x) (if (pair? (cdr x)) (null? (cddr x)) #f) #f))
                 bindings)
          ((lambda (vars vals)
             (if (identifier? (cadr expr))
                 `(,(rename 'lambda) ,vars
                   (,(rename 'letrec) (,(cadr expr)
                                      (,(rename 'lambda) ,vars
                                        ,@(cdr (cddr expr))))
                    ,@vars)
                   ,@vals)
                 `(,(rename 'lambda) ,vars ,@(cddr expr))))
           (map car bindings)
           (map cadr bindings))
          (error "bad let syntax" expr))))))

;; directives (must be followed by an eof or a delimiter)
#!fold-case
#!no-fold-case

;; numbers
+i -i +inf.0 -inf.0 -nan.0 +nan.0 -inf.0i +nan.0i
#e12
#i#xface
#o12357
#e#b00010101011110@110
22/7+4i
#e4/17-6.53i
#e1e-63
.4567
.67e-9
634e4
76.
#x#idead-facei

;; identifiers
! $ & % * / : < = > ? ^ _ ~ ;; special initials
foo.bar baz541
-@af
-+- -...- -. .+ + - ..._467
lambda
|afv asf\n\x0345;qa y()|
[f-z]

;; note that , and ,@ are NOT identifiers

;; characters
#\a #\b #\alarm #\backspace #\delete
#\escape #\newline #\null #\return #\space #\tab
#\x654afe
#\\ #\# #\( #\) #' #\" #\` #\,

;; strings
"dfs\n\t\x1234;foobar\
  continues here\
  last part"

"hello\nworld\x6235;!"

;; non-atomic
(a v c)
#(1 2 av)
#5=`(foo ,@baz . #2=#(x ,y #2# #5#)
#u8(5 1 6 7 4 #x17)
#(#|, (#|\ #\()))
#&123 #&foobar #&(foo bar)

(define (square x) (* x x))
(define answer 42)
(square answer)
